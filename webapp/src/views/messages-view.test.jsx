import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { artifactPanelStorageKey } from '../utils/artifact-panel-state';

function legacyAppsButton(container) {
  const menu = container.querySelector('.cloud-artifacts-overflow');
  if (!menu.open) menu.querySelector('summary').click();
  return [...menu.querySelectorAll('button')].find((button) => button.textContent === '旧版应用');
}

const { sourceJourney, artifactRefreshPreviewObserved, feedbackConfirm, feedbackNotify, screenshotRequest, useRealScreenshotHost, legacyCapabilityOwner, fileAnnotationCardEdit, fileAnnotationCardRemove, fileAnnotationSend } = vi.hoisted(() => ({
  sourceJourney: { enabled: false },
  artifactRefreshPreviewObserved: vi.fn(),
  feedbackConfirm: vi.fn(async () => true),
  feedbackNotify: vi.fn(),
  screenshotRequest: vi.fn(),
  useRealScreenshotHost: { current: false },
  legacyCapabilityOwner: { current: null },
  fileAnnotationCardEdit: vi.fn(),
  fileAnnotationCardRemove: vi.fn(),
  fileAnnotationSend: vi.fn(),
}));

vi.mock('../utils/gateway-annotation-drafts', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, readGatewayAnnotationDrafts: (...args) => {
    if (args[5] instanceof Map) legacyCapabilityOwner.current = args[5];
    return actual.readGatewayAnnotationDrafts(...args);
  } };
});

// The stub keeps UI wiring deterministic; the ordering regression drives the
// REAL shared host directly so a premature `off` (which voids the screenshot
// selection certificate) cannot hide behind this stub.
vi.mock('../gateway-annotations', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, createGatewayAnnotationHost: (options) => {
    const host = actual.createGatewayAnnotationHost(options);
    if (!useRealScreenshotHost.current) host.captureScreenshot = screenshotRequest;
    return host;
  } };
});

vi.mock('../components/feedback-system', () => ({
  useFeedback: () => ({ confirm: feedbackConfirm, notify: feedbackNotify }),
}));

vi.mock('../widgets/chat-message', async (importOriginal) => {
  const actual = await importOriginal();
  return {
  __esModule: true,
  hasWorkingSources: actual.hasWorkingSources,
  FileVersionAction: actual.FileVersionAction,
  workingWikiInjections: actual.workingWikiInjections,
  downloadableMediaURL: (url) => `${url}${url.includes('?') ? '&' : '?'}download=1`,
  default: function MockChatMessage(props) {
    if (sourceJourney.enabled) return <actual.default {...props} />;
    const [workingExpanded, setWorkingExpanded] = React.useState(false);
    const fileBlock = props.message?.content_blocks?.find?.((block) => block.type === 'file');
    const imageBlock = props.message?.content_blocks?.find?.((block) => block.type === 'image');
    const textBlocks = props.message?.content_blocks?.filter?.((block) => block.type === 'text') || [];
    return (
      <div
        className="mock-chat-message"
        data-conversation-question={props.questionAnchorKey || undefined}
        data-message-id={props.message?.id}
        data-message-content={typeof props.message?.content === 'string' ? props.message.content : ''}
        data-consecutive={String(Boolean(props.isConsecutive))}
        data-known-artifact-count={String(props.knownArtifacts?.length || 0)}
        data-working-only={String(Boolean(props.workingOnly))}
        data-working-expanded={String(workingExpanded)}
        data-working-complete={String(Boolean(props.workingComplete))}
        data-execution-state={props.executionState}
        data-show-thinking={String(props.showThinking)}
        data-reply-pending={props.replyPending}
        data-working-count={String(props.workingMessages?.length || 0)}
        data-working-message-ids={(props.workingMessages || []).map((message) => message.id).join(',')}
        data-artifacts-first={String(Boolean(props.artifactsFirst))}
        data-suppress-delivery-artifacts={String(Boolean(props.suppressDeliveryArtifacts))}
        data-compute-deliverable-count={String((props.computeDeliverablesMessage?.content_blocks || []).filter((block) => ['file', 'image', 'audio', 'voice'].includes(block?.type)).length)}
        data-compute-deliverable-names={(props.computeDeliverablesMessage?.content_blocks || []).filter((block) => ['file', 'image', 'audio', 'voice'].includes(block?.type)).map((block) => block?.payload?.name || '').filter(Boolean).join(',')}
        data-content-block-count={String(props.message?.content_blocks?.length || 0)}
        data-source-message-ids={(props.message?._display_source_messages || []).map(message => message.id).join(',')}
        data-text-block-roles={textBlocks.map((block) => block.presentation_role || 'body').join(',')}
        data-text-block-texts={textBlocks.map((block) => block.text || '').join('|')}
        data-sender-name={props.senderName || ''}
        data-sender-avatar={props.senderAvatarUrl || ''}
        data-sender-is-bot={String(Boolean(props.senderIsBot))}
      >
        {props.workingOnly && <button className="mock-toggle-working" onClick={() => setWorkingExpanded(!workingExpanded)} aria-label="展开执行步骤" />}
        {imageBlock && <button className="mock-open-image" onClick={(event) => props.onOpenImage?.('', event.currentTarget, imageBlock.payload)} aria-label="预览消息图片" />}
        {props.onReply && (
          <button
            type="button"
            className="mock-reply-message"
            data-message-id={props.message?.id}
            onClick={() => props.onReply(props.message.content, props.senderName)}
          >
            reply
          </button>
        )}
        {props.onRegenerate && (
          <button
            type="button"
            className="mock-regenerate-message"
            data-message-id={props.message?.id}
            onClick={() => props.onRegenerate(props.message)}
          >
            regenerate
          </button>
        )}
        {props.onEdit && (
          <button
            type="button"
            className="mock-edit-message"
            data-message-id={props.message?.id}
            onClick={() => props.onEdit(props.message)}
          >
            edit
          </button>
        )}
        {props.onCreateConversationFork && (
          <button type="button" className="mock-create-conversation-fork"
            disabled={props.conversationForkDisabled} onClick={props.onCreateConversationFork}>
            复制对话
          </button>
        )}
        {props.onCreateConversationShare && (
          <button
            type="button"
            className="mock-create-conversation-share"
            data-message-id={props.message?.id}
            onClick={props.onCreateConversationShare}
          >
            制作分享图
          </button>
        )}
        {props.onOpenArtifactApp && (
          <>
            <button
              type="button"
              className="mock-open-artifact-app"
              data-message-id={props.message?.id}
              onClick={() => props.onOpenArtifactApp((props.knownArtifacts || [])[0])}
            >
              open-artifact-app
            </button>
            <button
              type="button"
              className="mock-open-artifact-app-new-page"
              data-message-id={props.message?.id}
              onClick={() => props.onOpenArtifactApp((props.knownArtifacts || [])[0], { newPage: true })}
            >
              open-artifact-app-new-page
            </button>
          </>
        )}
        {fileBlock && (
          <button
            type="button"
            className="mock-open-preview"
            onClick={() => props.onPreviewFile?.(fileBlock.payload)}
          >
            open preview
          </button>
        )}
      </div>
    );
  },
  FilePreviewPanel: function MockFilePreviewPanel({
    file,
    onBack,
    onClose,
    onBeforeLeave,
    backgroundRef,
    onRemoteArtifactFrameChange,
    pendingRemoteArtifactFile,
    onRemoteArtifactRefreshReady,
    onRemoteArtifactRefreshFailed,
    onOpenRemoteArtifactFullscreen,
    onFileAnnotationDraftSummaryChange,
    workspaceFullscreen,
    onToggleWorkspaceFullscreen,
  }) {
    onRemoteArtifactFrameChange?.(file?.artifact_frame_binding || null);
    React.useEffect(() => {
      if (pendingRemoteArtifactFile) artifactRefreshPreviewObserved(pendingRemoteArtifactFile);
    }, [pendingRemoteArtifactFile]);
    return (
      <aside
        className="mock-file-preview"
        data-url={file?.url || ''}
        data-pending-url={pendingRemoteArtifactFile?.url || ''}
        data-background-class={backgroundRef?.current?.className || ''}
      >
        {file?.name || 'preview'}
        {file?.annotation_source && (
          <button type="button" className="mock-add-file-annotation" onClick={() => {
            const showDrafts = supplement => onFileAnnotationDraftSummaryChange?.({
            supplement,
            setSupplement: showDrafts,
            source: file.annotation_source,
            entries: [{ id: 'first', body: '把这里的蓝色换浅一点' }, { id: 'second', body: '把标题往上移' }],
            canSend: true,
            onSend: () => fileAnnotationSend(supplement),
            onEdit: fileAnnotationCardEdit,
            onRemove: fileAnnotationCardRemove,
          });
            showDrafts('');
          }}>add file annotation</button>
        )}
        {onToggleWorkspaceFullscreen && (
          <button className="cc-workspace-fullscreen-action" type="button"
            aria-label={workspaceFullscreen ? '还原应用视图' : '全屏查看应用'}
            onClick={onToggleWorkspaceFullscreen}>expand workspace</button>
        )}
        {onBack && (
          <button type="button" aria-label="返回云文件" onClick={onBack}>
            back
          </button>
        )}
        {pendingRemoteArtifactFile && (
          <>
            <button
              type="button"
              className="mock-ready-artifact-refresh"
              onClick={() => onRemoteArtifactRefreshReady?.(pendingRemoteArtifactFile)}
            >
              ready refresh
            </button>
            <button
              type="button"
              className="mock-fail-artifact-refresh"
              onClick={() => onRemoteArtifactRefreshFailed?.(pendingRemoteArtifactFile)}
            >
              fail refresh
            </button>
          </>
        )}
        {file?.artifact_id && (
          <button
            type="button"
            className="mock-open-artifact-fullscreen"
            onClick={() => onOpenRemoteArtifactFullscreen?.(file)}
          >
            open fullscreen
          </button>
        )}
        <button type="button" className="mock-close-preview" onClick={async () => {
          if (await onBeforeLeave?.() !== false) onClose?.();
        }}>close</button>
      </aside>
    );
  },
  createCloudArtifactPreviewFile: (artifact) => {
    const agentUID = Number(artifact.agent_uid || artifact.agentUid || artifact.artifact_agent_uid || 0);
    return {
      name: artifact.title || artifact.id,
      url: artifact.url,
      mime_type: 'text/html',
      artifact_id: artifact.id,
      publish_version: artifact.publish_version || null,
      artifact_agent_uid: agentUID || undefined,
      artifact_frame_binding: artifact.artifact_frame_binding
        ? { ...artifact.artifact_frame_binding, agentUid: agentUID || undefined }
        : null,
    };
  },
  previewFileDescriptor: (file) => {
    const name = String(file?.name || file?.url || '').toLowerCase();
    const canPreview = /\.(?:csv|html?|json|md|pdf|txt|xlsx|xml)(?:[?#].*)?$/.test(name);
    return {
      url: file?.url || '',
      canPreview,
      downloadURL: file?.url || '',
    };
  },
  };
});

vi.mock('../widgets/avatar', () => ({
  default: function MockAvatar() {
    return null;
  },
}));

vi.mock('../utils/conversation-share-image', () => ({
  conversationShareMessageKey: (message, index = 0) => String(
    message?.id ?? message?.seq_id ?? `share-message-${index}`,
  ),
  conversationShareText: (message) => {
    const blocks = Array.isArray(message?.content_blocks) ? message.content_blocks : [];
    if (blocks.length > 0) {
      return blocks.map((block) => block?.text || block?.payload?.name || '').filter(Boolean).join('\n');
    }
    return typeof message?.content === 'string' ? message.content : message?.content?.text || '';
  },
  downloadConversationShareImage: vi.fn(async () => true),
  downloadConversationShareImages: vi.fn(async () => true),
  isMobileConversationShareBrowser: vi.fn(() => false),
  openConversationShareImageForManualSave: vi.fn(() => true),
  renderConversationShareImage: vi.fn(async () => ({
    dataUrl: 'data:image/png;base64,catsco-share',
    width: 1080,
    height: 1440,
  })),
}));

vi.mock('../api', () => ({
  api: {
    getMessages: vi.fn(),
    getWikiInjection: vi.fn(),
    voteOnWikiInjection: vi.fn(),
    getConversations: vi.fn(async () => ({ conversations: [] })),
    getConversationFork: vi.fn(async () => { throw Object.assign(new Error('session_fork_not_found'), { status: 404 }); }),
    forkConversation: vi.fn(),
    getFriends: vi.fn(),
    getAgents: vi.fn(),
    getBotDefinitionPrompt: vi.fn(),
    updateBotDefinitionPrompt: vi.fn(),
    getAgentQuota: vi.fn(),
    getGroupInfo: vi.fn(),
    createChannelIdentityMobileLink: vi.fn(),
    createArtifactContextSnapshot: vi.fn(),
    invalidateArtifactContextSnapshot: vi.fn(),
    createArtifactTask: vi.fn(),
    getArtifactTask: vi.fn(),
    failArtifactTask: vi.fn(),
    sendMessage: vi.fn(),
    sendArtifactAnnotations: vi.fn(),
    revokeArtifactOpenBinding: vi.fn(async () => ({})),
    uploadFile: vi.fn(),
    createMobileUploadSession: vi.fn(),
    getMobileUploadSession: vi.fn(),
    getCloudWorkers: vi.fn(),
    getCloudArtifacts: vi.fn(),
    listArtifactApps: vi.fn(),
    listArtifactV2Apps: vi.fn(),
    requestArtifactLaunch: vi.fn(),
    getAgentFiles: vi.fn(),
    getTopicFiles: vi.fn(),
    deleteCloudArtifact: vi.fn(),
    restoreCloudArtifact: vi.fn(),
  },
  wsSendMessage: vi.fn(),
  wsSendTaskControl: vi.fn(),
  wsSendTyping: vi.fn(),
  wsSendRead: vi.fn(),
  wsSendArtifactResultReceipt: vi.fn(),
  onWSMessage: vi.fn(() => vi.fn()),
  updateTopicSeq: vi.fn(),
  isWSConnected: vi.fn(() => true),
  getApiBaseURL: () => window.location.origin,
  resolveMediaURL: (url) => url,
}));

import MessagesView, {
  canonicalizeStructuredMentionText,
  collectStructuredMentionTargets,
  composeInjectionTopic,
  gatewayAppsAsArtifacts,
  mergeArtifactSources,
  mergeOwnServerEcho,
  ImageGalleryPreview,
  mergeCloudWorkerSnapshots,
  reconcileRenderedGroupConsecutiveness,
  reconcileStructuredMentionSelections,
  replayDraft,
  resetArtifactV2ProbeCache,
  shouldConvertPastedTextToDocument,
} from './messages-view';
import { api, onWSMessage, wsSendArtifactResultReceipt, wsSendTaskControl, updateTopicSeq } from '../api';
import { createComposerQueueStore } from '../widgets/composer-queue';
import { writeLocalVersionBinding } from '../office/version-binding';
import { listPendingVersions } from '../office/pending-versions';
import { CHAT_ATTACHMENT_DRAG_FALLBACK_TYPE, CHAT_ATTACHMENT_DRAG_TYPE, writeChatAttachmentDrag } from '../chat-attachment-drag';
import {
  downloadConversationShareImage,
  downloadConversationShareImages,
  isMobileConversationShareBrowser,
  openConversationShareImageForManualSave,
  renderConversationShareImage,
} from '../utils/conversation-share-image';
import {
  ARTIFACT_PREVIEW_COORDINATION_CONTRACT,
  createArtifactPreviewMessage,
} from '../artifact-preview-coordinator';
import {
  createComposerDraftStore,
  writeComposerInputDraft,
  writeComposerPhoneUploadSession,
} from '../utils/composer-draft-storage';
import { promoGatewayApp, promoRegistryArtifact } from '../test-fixtures/promo-gateway';

const openchatThemeCss = readFileSync(
  resolve(process.cwd(), 'src/css/openchat-theme.css'),
  'utf8',
);

const user = {
  uid: 1,
  username: 'me',
  display_name: 'Me',
  avatar_url: '',
  account_type: 'human',
};
const ARTIFACT_REGISTRY_POLL_MS_FOR_TEST = 5000;
const artifactPreviewChannels = [];

describe('cloud-worker update snapshots', () => {
  it('preserves a known update while a refresh omits release metadata', () => {
    const previous = [{ uid: 42, latest_release: 'v1.5.3', update_available: true }];
    const next = [{ uid: 42, app_version: 'v1.5.2' }];
    expect(mergeCloudWorkerSnapshots(previous, next)).toEqual([{
      uid: 42,
      app_version: 'v1.5.2',
      latest_release: 'v1.5.3',
      update_available: true,
    }]);
  });

  it('uses a complete refresh snapshot when release metadata is present', () => {
    const previous = [{ uid: 42, latest_release: 'v1.5.3', update_available: true }];
    const next = [{ uid: 42, latest_release: 'v1.5.4', update_available: false }];
    expect(mergeCloudWorkerSnapshots(previous, next)).toEqual(next);
  });

  it('does not turn malformed worker entries into an update', () => {
    const previous = [{ uid: 42, latest_release: 'v1.5.3', update_available: true }];
    expect(mergeCloudWorkerSnapshots(previous, null)).toEqual([]);
    expect(mergeCloudWorkerSnapshots(previous, [{ username: 'missing-uid' }])).toEqual([
      { username: 'missing-uid' },
    ]);
  });
});

class MockArtifactPreviewChannel {
  constructor(name) {
    this.name = name;
    this.onmessage = null;
    this.posted = [];
    this.closed = false;
    this.onPost = null;
    artifactPreviewChannels.push(this);
  }

  postMessage(message) {
    this.posted.push(message);
    this.onPost?.(message);
  }

  receive(message) {
    this.onmessage?.({ data: message });
  }

  close() {
    this.closed = true;
  }
}

function renderTopic(root, topic, extraProps = {}) {
  root.render(
    <MessagesView
      topic={topic}
      topicName={topic}
      user={user}
      isGroup={false}
      groupId={null}
      topicAvatarUrl=""
      onTopicUpdated={vi.fn()}
      {...extraProps}
    />
  );
}

async function mountTopic(root, topic, extraProps = {}) {
  await act(async () => {
    renderTopic(root, topic, extraProps);
    await Promise.resolve();
  });
}

function typeDraft(textarea, value) {
  textarea.value = value;
  Simulate.change(textarea, {
    target: {
      value,
      selectionStart: value.length,
    },
  });
}

function pasteInto(textarea, { text = '', files = [] } = {}) {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  const items = files.map((file) => ({ kind: 'file', getAsFile: () => file }));
  Object.defineProperty(event, 'clipboardData', {
    configurable: true,
    value: {
      files,
      items,
      getData: (type) => (type === 'text/plain' ? text : ''),
    },
  });
  textarea.dispatchEvent(event);
  return event;
}

async function openPhoneUploadFromComposer(container) {
  const toggle = container.querySelector('button[aria-label="添加文件或图片"]');
  await act(async () => Simulate.click(toggle));
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  const button = container.querySelector('.v3-attachment-menu.is-open button[aria-label="手机扫码上传"]');
  expect(button).not.toBeNull();
  await act(async () => Simulate.click(button));
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  return button;
}

function draftWithPhoneUpload(sessionId = 'abc123') {
  const store = createComposerDraftStore();
  writeComposerPhoneUploadSession(store, 'p2p_1_2', { session_id: sessionId });
  return store;
}

// Restore an existing session through the shared draft subscription. The
// pending poll holds Send at the same point as a slow upload response.
async function deferPhoneUploadPoll(store, topic = 'p2p_1_2') {
  const poll = deferred();
  api.getMobileUploadSession.mockReturnValueOnce(poll.promise);
  await act(async () => {
    writeComposerPhoneUploadSession(store, topic, { session_id: 'abc123' });
  });
  expect(api.getMobileUploadSession).toHaveBeenCalledWith('abc123');
  return poll.resolve;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function composerAgentFixtures() {
  return {
    codeAgent: {
      uid: 2,
      username: 'code-agent',
      display_name: '代码审查助手',
      topic_id: 'p2p_1_2',
      is_bot: true,
    },
    opsAgent: {
      uid: 3,
      username: 'ops-agent',
      display_name: '运营数据助手',
      topic_id: 'p2p_1_3',
      is_bot: true,
    },
  };
}

function mockAgentPeer(peerId = 2) {
  api.getAgents.mockResolvedValue({
    agents: [{
      uid: peerId,
      username: 'agent-peer',
      display_name: 'Agent Peer',
      is_bot: true,
    }],
  });
}

// Stream deltas that arrive within one frame are applied together.
async function nextAnimationFrame() {
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => resolve()));
  });
}

async function flushPromises(count = 8) {
  for (let index = 0; index < count; index += 1) {
    await Promise.resolve();
  }
}

// The frame belonging to the conversation on screen.
//
// Several conversations can hold a live panel at the same time, and they are
// deliberately rendered in a fixed order rather than "active first" — moving a
// frame in the DOM reloads it. So the first frame in document order is not
// necessarily the visible one; the parked ones are marked `data-panel-parked`.
function activeGatewayFrame(container) {
  return container.querySelector('.v3-file-preview-shell:not([data-panel-parked]) .cloud-artifacts-gateway-frame')
    || container.querySelector('.cloud-artifacts-gateway-frame');
}

function dispatchFrameMessage(source, origin, data) {
  const event = new Event('message');
  Object.defineProperties(event, {
    source: { value: source },
    origin: { value: origin },
    data: { value: data },
  });
  window.dispatchEvent(event);
}

describe('gateway application injection target', () => {
  it('injects in place when the application was opened in the conversation on screen', () => {
    // The reported case: the application is opened from a group, so the binding
    // names that group and the text stays there.
    expect(composeInjectionTopic({
      bindingTopic: 'grp_4133',
      currentTopic: 'grp_4133',
    })).toBe('grp_4133');
  });

  it('injects in place in a one-to-one conversation with the owning bot', () => {
    expect(composeInjectionTopic({
      bindingTopic: 'p2p_116_365',
      currentTopic: 'p2p_116_365',
    })).toBe('p2p_116_365');
  });

  it('falls back when the user has moved to another conversation', () => {
    // The binding still names where the application was opened, but the user is
    // looking somewhere else now, so the text must go to the owner's own
    // conversation rather than into whatever happens to be on screen.
    expect(composeInjectionTopic({
      bindingTopic: 'grp_4133',
      currentTopic: 'p2p_116_42',
    })).toBe('');
  });

  it('falls back when no conversation is open', () => {
    expect(composeInjectionTopic({
      bindingTopic: 'grp_4133',
      currentTopic: '',
    })).toBe('');
  });

  it('falls back when the binding carries no conversation', () => {
    expect(composeInjectionTopic({
      bindingTopic: '',
      currentTopic: 'grp_4133',
    })).toBe('');
    expect(composeInjectionTopic({ bindingTopic: undefined, currentTopic: undefined })).toBe('');
  });

  it('ignores surrounding whitespace when comparing conversations', () => {
    expect(composeInjectionTopic({
      bindingTopic: ' grp_4133 ',
      currentTopic: 'grp_4133',
    })).toBe('grp_4133');
  });
});
describe('structured composer mention provenance', () => {
  it('does not promote hand-typed uid-like text into structured targets', () => {
    expect(collectStructuredMentionTargets('@usr42 请处理', [])).toEqual([]);
  });

  it('keeps picker selections across edits outside the selected token', () => {
    const selection = [{ target: 'usr42', start: 0, end: 6 }];
    const afterAppending = reconcileStructuredMentionSelections('@usr42 ', '@usr42 处理', selection);
    const reconciled = reconcileStructuredMentionSelections('@usr42 处理', '请 @usr42 处理', afterAppending);
    expect(reconciled).toEqual([{ target: 'usr42', start: 2, end: 8 }]);
    expect(collectStructuredMentionTargets('请 @usr42 处理', reconciled)).toEqual(['usr42']);
  });

  it('keeps the uid target while the selected token uses the Agent display name', () => {
    const selection = [{ target: 'usr42', label: '市场助手', start: 0, end: 5 }];
    const afterAppending = reconcileStructuredMentionSelections('@市场助手 ', '@市场助手 请处理', selection);
    const reconciled = reconcileStructuredMentionSelections('@市场助手 请处理', '请 @市场助手 请处理', afterAppending);

    expect(reconciled).toEqual([{
      target: 'usr42',
      label: '市场助手',
      start: 2,
      end: 7,
    }]);
    expect(collectStructuredMentionTargets('请 @市场助手 请处理', reconciled)).toEqual(['usr42']);
    expect(canonicalizeStructuredMentionText('请 @市场助手 请处理', reconciled)).toBe('请 @usr42 请处理');
  });

  it('matches a UID server echo to its display-name optimistic message', () => {
    const optimisticMessage = {
      id: 100,
      from_uid: 1,
      content: '@市场助手 请处理',
      _canonical_content: '@usr42 请处理',
      _pending: true,
    };
    const serverMessage = {
      id: 101,
      seq_id: 101,
      from_uid: 1,
      content: '@usr42 请处理',
    };

    expect(mergeOwnServerEcho([optimisticMessage], serverMessage, 1)).toEqual([serverMessage]);
    expect(mergeOwnServerEcho([optimisticMessage], serverMessage, 2)).toBeNull();
  });

  it('keeps the picker-only all-bots target across surrounding edits', () => {
    const selection = [{ target: 'all', start: 0, end: 4 }];
    const afterAppending = reconcileStructuredMentionSelections('@所有人 ', '@所有人 一起处理', selection);
    const reconciled = reconcileStructuredMentionSelections('@所有人 一起处理', '请 @所有人 一起处理', afterAppending);
    expect(reconciled).toEqual([{ target: 'all', start: 2, end: 6 }]);
    expect(collectStructuredMentionTargets('请 @所有人 一起处理', reconciled)).toEqual(['all']);
    expect(collectStructuredMentionTargets('@所有人 一起处理', [])).toEqual([]);
  });

  it('drops picker provenance when the selected token is edited', () => {
    const selection = [{ target: 'usr42', start: 0, end: 6 }];
    expect(reconcileStructuredMentionSelections('@usr42 ', '@usr43 ', selection)).toEqual([]);
  });

  it('drops picker provenance when text is inserted against the token boundary', () => {
    const selection = [{ target: 'usr42', start: 0, end: 6 }];
    expect(reconcileStructuredMentionSelections('@usr42 ', '@usr42x ', selection)).toEqual([]);
    expect(collectStructuredMentionTargets('@usr42x ', selection)).toEqual([]);
  });

});

describe('ImageGalleryPreview', () => {
  let container;
  let root;

  beforeEach(() => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    document.querySelector('.oc-rich-image-gallery-preview')?.remove();
  });

  it('navigates by annotation, preserves the view and skips text-only entries without renumbering', async () => {
    const items = [[1, '选区'], [1, '全图'], [2, '选区'], [2, '全图'], [4, '选区']].map(([position, view], i) => ({
      position, view, total: 4, id: String(i), payload: { url: `/uploads/images/${i}.png` },
    }));
    const change = vi.fn();
    const render = index => root.render(<ImageGalleryPreview item={items[index]} index={index}
      items={items} onClose={() => {}} onChange={change} triggerRef={{ current: null }} />);
    await act(async () => render(2));
    expect(document.querySelector('.cc-gallery-annotation').textContent).toContain('第 2 / 4 处');
    await act(async () => document.querySelector('.cc-gallery-annotation [aria-pressed="false"]').click());
    expect(change).toHaveBeenLastCalledWith(3);
    await act(async () => render(3));
    await act(async () => document.querySelector('[aria-label="上一处批注"]').click());
    expect(change).toHaveBeenLastCalledWith(1);
    await act(async () => document.querySelector('[aria-label="下一处批注"]').click());
    expect(change).toHaveBeenLastCalledWith(4);
    await act(async () => render(4));
    expect(document.querySelector('[aria-label="下一处批注"]').disabled).toBe(true);
  });

  it('shows boundary controls, supports keyboard navigation, and restores the trigger focus', async () => {
    const trigger = document.createElement('button');
    trigger.type = 'button';
    document.body.appendChild(trigger);
    const triggerRef = { current: trigger };
    const items = [
      { id: 'one', payload: { url: '/uploads/images/one.png', name: 'one.png' } },
      { id: 'two', payload: { url: '/uploads/images/two.png', name: 'two.png' } },
      { id: 'three', payload: { url: '/uploads/images/three.png', name: 'three.png' } },
    ];
    let selectedIndex = 0;
    const render = () => root.render(
      <ImageGalleryPreview
        item={items[selectedIndex]}
        index={selectedIndex}
        items={items}
        triggerRef={triggerRef}
        onClose={() => root.render(null)}
        onChange={(nextIndex) => {
          selectedIndex = nextIndex;
          render();
        }}
      />,
    );

    await act(async () => render());
    expect(document.querySelector('[aria-label="上一张图片"]')).not.toBeNull();
    expect(document.querySelector('[aria-label="上一张图片"]')?.disabled).toBe(true);
    expect(document.querySelector('.oc-rich-image-gallery-name').textContent).toBe('one.png');
    expect(document.querySelector('.image-viewport-toolbar').textContent).toContain('适应窗口');
    expect(document.querySelector('[aria-label="下一张图片"]')).not.toBeNull();
    expect(document.querySelector('[aria-label="下一张图片"]')?.disabled).toBe(false);
    const download = document.querySelector('a.oc-rich-media-preview-download');
    expect(download?.getAttribute('aria-label')).toBe('下载图片 one.png');
    expect(download?.getAttribute('href')).toBe('/uploads/images/one.png?download=1&name=one.png');
    expect(download?.getAttribute('download')).toBe('one.png');

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(document.querySelector('.oc-rich-image-preview-media')?.getAttribute('src')).toBe('/uploads/images/two.png');
    expect(document.querySelector('.oc-rich-image-gallery-name').textContent).toBe('two.png');
    expect(document.querySelector('a.oc-rich-media-preview-download')?.getAttribute('href'))
      .toBe('/uploads/images/two.png?download=1&name=two.png');
    expect(document.querySelector('[aria-label="上一张图片"]')).not.toBeNull();
    expect(document.querySelector('[aria-label="上一张图片"]')?.disabled).toBe(false);
    expect(document.querySelector('[aria-label="下一张图片"]')?.disabled).toBe(false);

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(document.querySelector('.oc-rich-image-preview-media')?.getAttribute('src')).toBe('/uploads/images/three.png');
    expect(document.querySelector('[aria-label="上一张图片"]')?.disabled).toBe(false);
    expect(document.querySelector('[aria-label="下一张图片"]')?.disabled).toBe(true);

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.querySelector('.oc-rich-image-gallery-preview')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });
});

describe('long pasted text detection', () => {
  it('keeps ordinary multi-paragraph text inline', () => {
    expect(shouldConvertPastedTextToDocument('一段普通文字\n\n再补充一段。')).toBe(false);
  });

  it('recognizes very long text and substantial multi-line text', () => {
    expect(shouldConvertPastedTextToDocument('长'.repeat(4000))).toBe(true);
    expect(shouldConvertPastedTextToDocument(Array.from({ length: 60 }, () => '一行较长的内容'.repeat(6)).join('\n'))).toBe(true);
  });
});

describe('cloud worker pending notice', () => {
  let container;
  let root;

  beforeEach(() => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.clear();
    sessionStorage.clear();
    api.getMessages.mockResolvedValue({ messages: [] });
    api.getFriends.mockResolvedValue({ friends: [] });
    api.getAgents.mockResolvedValue({ agents: [] });
    api.getAgentQuota.mockResolvedValue({ configured: false, shared: true });
    api.getCloudArtifacts.mockResolvedValue({ artifacts: [] });
    api.getAgentFiles.mockResolvedValue({ files: [], has_more: false, next_before_id: 0 });
    api.getTopicFiles.mockResolvedValue({ files: [], has_more: false, next_before_id: 0 });
    api.getCloudWorkers.mockResolvedValue({ workers: [] });
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    vi.useRealTimers();
    container.remove();
    vi.clearAllMocks();
  });

  it('shows a persistent notice while the cloud worker has not connected', async () => {
    api.getCloudWorkers.mockResolvedValue({
      workers: [{
        uid: 2,
        tenant_name: 'tenant-a',
        display_name: '云端审查助手',
        username: 'bot-cloud-1',
        runtime_status: 'not_connected',
        created_time: new Date().toISOString(),
      }],
    });
    await mountTopic(root, 'p2p_1_2');
    await flushPromises();
    expect(container.querySelector('.cc-cloud-worker-pending-notice')).not.toBeNull();
    expect(container.textContent).toContain('尚未上线');
  });

  it('hides the notice once the cloud worker is connected', async () => {
    api.getCloudWorkers.mockResolvedValue({
      workers: [{
        uid: 2,
        tenant_name: 'tenant-a',
        display_name: '云端审查助手',
        username: 'bot-cloud-1',
        runtime_status: 'connected',
      }],
    });
    await mountTopic(root, 'p2p_1_2');
    await flushPromises();
    expect(container.querySelector('.cc-cloud-worker-pending-notice')).toBeNull();
  });

  it('shows the notice in an agent-task conversation', async () => {
    api.getGroupInfo.mockResolvedValue({
      members: [
        { user_id: 1, display_name: 'Me', account_type: 'human' },
        { user_id: 2, display_name: '云端审查助手', account_type: 'bot', is_bot: true },
      ],
      group: { id: 10, name: '云员工任务', has_bot: true, is_agent_task: true },
    });
    api.getCloudWorkers.mockResolvedValue({
      workers: [{
        uid: 2,
        tenant_name: 'tenant-a',
        display_name: '云端审查助手',
        username: 'bot-cloud-1',
        runtime_status: 'not_connected',
        created_time: new Date().toISOString(),
      }],
    });
    await mountTopic(root, 'grp_10', { isGroup: true, groupId: 10 });
    await flushPromises();
    expect(container.querySelector('.cc-cloud-worker-pending-notice')).not.toBeNull();
    expect(container.textContent).toContain('尚未上线');
  });

  it('hides the notice for an established worker that dropped offline', async () => {
    api.getCloudWorkers.mockResolvedValue({
      workers: [{
        uid: 2,
        tenant_name: 'tenant-a',
        display_name: '云端审查助手',
        username: 'bot-cloud-1',
        runtime_status: 'not_connected',
        created_time: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
      }],
    });
    await mountTopic(root, 'p2p_1_2');
    await flushPromises();
    expect(container.querySelector('.cc-cloud-worker-pending-notice')).toBeNull();
  });

  it('clears the notice automatically once the worker connects', async () => {
    vi.useFakeTimers();
    const fresh = new Date().toISOString();
    api.getCloudWorkers
      .mockResolvedValueOnce({
        workers: [{
          uid: 2,
          tenant_name: 'tenant-a',
          display_name: '云端审查助手',
          username: 'bot-cloud-1',
          runtime_status: 'not_connected',
          created_time: fresh,
        }],
      })
      .mockResolvedValue({
        workers: [{
          uid: 2,
          tenant_name: 'tenant-a',
          display_name: '云端审查助手',
          username: 'bot-cloud-1',
          runtime_status: 'connected',
          created_time: fresh,
        }],
      });
    await mountTopic(root, 'p2p_1_2');
    await flushPromises();
    expect(container.querySelector('.cc-cloud-worker-pending-notice')).not.toBeNull();

    // While the worker is pending the roster polls; once it reports connected
    // the notice clears without any manual refresh.
    await act(async () => {
      vi.advanceTimersByTime(10_100);
      await flushPromises();
    });
    expect(container.querySelector('.cc-cloud-worker-pending-notice')).toBeNull();
  });
});

describe('MessagesView composer draft isolation', () => {
  let container;
  let root;
  let wsHandler;
  let originalIntersectionObserver;

  beforeEach(() => {
    sourceJourney.enabled = false;
    global.IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.clear();
    sessionStorage.clear();
    artifactPreviewChannels.length = 0;
    vi.stubGlobal('BroadcastChannel', MockArtifactPreviewChannel);
    api.getMessages.mockResolvedValue({ messages: [] });
    api.getFriends.mockResolvedValue({ friends: [] });
    api.getAgents.mockResolvedValue({ agents: [] });
    api.getAgentQuota.mockResolvedValue({ configured: false, shared: true });
    api.createChannelIdentityMobileLink.mockResolvedValue({ qr_value: 'https://app.catsco.cc/mobile-link' });
    api.getGroupInfo.mockResolvedValue({ members: [], group: null });
    api.createArtifactContextSnapshot.mockResolvedValue({
      contract_version: 'catsco.artifact-context-ref.v1',
      context_ref: `acr_${'x'.repeat(43)}`,
      expires_at: '2026-08-14T12:05:00Z',
      revision: 1,
    });
    api.invalidateArtifactContextSnapshot.mockResolvedValue({ ok: true });
    api.createArtifactTask.mockResolvedValue({});
    api.getArtifactTask.mockResolvedValue({});
    api.failArtifactTask.mockResolvedValue({ ok: true });
    api.sendMessage.mockResolvedValue({ seq_id: 100 });
    api.getCloudWorkers.mockResolvedValue({ workers: [] });
    api.getCloudArtifacts.mockResolvedValue({ artifacts: [] });
    // The registry effect reads the gateway list too, so it needs the same
    // per-test default as the registry call above. Without it a test that sets
    // this mock leaks its value into every later test: clearAllMocks() in
    // afterEach clears calls but keeps mockResolvedValue.
    api.listArtifactApps.mockResolvedValue({ apps: [] });
    resetArtifactV2ProbeCache();
    api.listArtifactV2Apps.mockRejectedValue(Object.assign(new Error('not found'), { status: 404 }));
    feedbackConfirm.mockReset();
    feedbackConfirm.mockResolvedValue(true);
    feedbackNotify.mockReset();
    api.getAgentFiles.mockResolvedValue({ files: [], has_more: false, next_before_id: 0 });
    api.getTopicFiles.mockResolvedValue({ files: [], has_more: false, next_before_id: 0 });
    api.uploadFile.mockResolvedValue({
      file_key: '20260610_default.jpg',
      url: '/uploads/images/20260610_default.jpg',
      name: 'default.jpg',
      size: 12,
      mime_type: 'image/jpeg',
    });
    api.createMobileUploadSession.mockResolvedValue({
      session_id: 'abc123',
      upload_url: '/mobile-upload/abc123',
      api_upload_url: '/api/mobile-upload/sessions/abc123/files',
    });
    api.getMobileUploadSession.mockResolvedValue({ session_id: 'abc123', files: [] });
    isMobileConversationShareBrowser.mockReturnValue(false);
    wsHandler = null;
    onWSMessage.mockImplementation((handler) => {
      wsHandler = handler;
      return vi.fn();
    });

    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    originalIntersectionObserver = window.IntersectionObserver;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    vi.useRealTimers();
    vi.unstubAllGlobals();
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.liquidVariant;
    window.IntersectionObserver = originalIntersectionObserver;
    container.remove();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('keeps the message view mountable when browser storage is blocked', async () => {
    const originalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('Storage access is blocked', 'SecurityError');
      },
    });

    try {
      await mountTopic(root, 'p2p_1_2');
      expect(container.querySelector('textarea')).toBeTruthy();
    } finally {
      Object.defineProperty(globalThis, 'localStorage', originalStorageDescriptor);
    }
  });

  it.each(['owner', 'friend'])('copies a %s agent conversation and opens the normal target without sending a message', async (relation) => {
    const onActivateTopic = vi.fn();
    api.getAgents.mockResolvedValue({ agents: [{ uid: 2, topic_id: 'p2p_1_2', relation, display_name: 'Agent' }] });
    api.forkConversation.mockImplementation(async payload => ({
      ...payload, target_topic_id: 'grp_99', state: 'ready',
    }));
    api.getMessages.mockResolvedValueOnce({ messages: [{
      id: 42, from_uid: 2, type: 'text', content: 'Agent reply', created_at: '2026-10-23T00:00:00Z',
    }] });
    await mountTopic(root, 'p2p_1_2', { onActivateTopic });
    expect(container.querySelector('[aria-label="会话操作"]')).toBeNull();
    const action = container.querySelector('.mock-create-conversation-fork');
    expect(action.textContent).toContain('复制对话');
    await act(async () => action.click());
    expect(container.textContent).toContain('新会话已就绪');
    expect(api.forkConversation).toHaveBeenCalledWith(expect.objectContaining({ source_topic_id: 'p2p_1_2' }), expect.any(Object));
    expect(api.sendMessage).not.toHaveBeenCalled();
    await act(async () => Array.from(container.querySelectorAll('button')).find(button => button.textContent.includes('打开新会话')).click());
    expect(onActivateTopic).toHaveBeenCalledWith(expect.objectContaining({ topicId: 'grp_99', isGroup: true, isAgentTask: true }));
  });

  it('does not offer a fork for a multi-human agent task or a human p2p', async () => {
    api.getMessages.mockResolvedValue({ messages: [{
      id: 42, from_uid: 2, type: 'text', content: 'Existing reply', created_at: '2026-10-23T00:00:00Z',
    }] });
    api.getAgents.mockResolvedValue({ agents: [{ uid: 2, is_owner: true }] });
    api.getGroupInfo.mockResolvedValue({ group: { id: 10, kind: 'agent_task' }, members: [
      { user_id: 1, role: 'owner' }, { user_id: 2, is_bot: true }, { user_id: 3 },
    ] });
    await mountTopic(root, 'grp_10', { isGroup: true, groupId: 10 });
    expect(container.querySelector('[aria-label="会话操作"]')).toBeNull();
    expect(container.querySelector('.mock-create-conversation-fork')).toBeNull();
    await mountTopic(root, 'p2p_1_3');
    expect(container.querySelector('[aria-label="会话操作"]')).toBeNull();
    expect(container.querySelector('.mock-create-conversation-fork')).toBeNull();
  });

  it.each(['history-first', 'check-first'])('uses one initial conversation loader when requests finish %s', async (order) => {
    let resolveHistory, rejectCheck;
    api.getMessages.mockImplementationOnce(() => new Promise(resolve => { resolveHistory = resolve; }));
    api.getConversationFork.mockImplementationOnce(() => new Promise((resolve, reject) => { rejectCheck = reject; }));
    await mountTopic(root, 'grp_99', { isGroup: true, groupId: 99 });
    expect(container.querySelector('.cc-history-loading')).not.toBeNull();
    expect(container.textContent).not.toContain('正在确认会话状态');
    expect(container.querySelector('textarea').disabled).toBe(true);
    const historyReady = async () => act(async () => { resolveHistory({ messages: [] }); await flushPromises(); });
    const checkReady = async () => act(async () => {
      rejectCheck(Object.assign(new Error('session_fork_not_found'), { status: 404 }));
      await flushPromises();
    });
    if (order === 'history-first') {
      await historyReady();
      expect(container.querySelector('.cc-history-loading')).toBeNull();
      expect(container.textContent).toContain('正在确认会话状态');
      expect(container.querySelector('textarea').disabled).toBe(true);
      await checkReady();
    } else {
      await checkReady();
      expect(container.querySelector('.cc-history-loading')).not.toBeNull();
      expect(container.textContent).not.toContain('正在确认会话状态');
      await historyReady();
    }
    expect(container.querySelector('.cc-history-loading')).toBeNull();
    expect(container.textContent).not.toContain('正在确认会话状态');
    expect(api.sendMessage).not.toHaveBeenCalled();
  });

  it('disables the pending target composer without marking the copy in the chat', async () => {
    api.getConversationFork.mockResolvedValueOnce({
      request_id: 'pending-copy', source_topic_id: 'p2p_1_2', target_topic_id: 'grp_99', state: 'pending',
    });
    await mountTopic(root, 'grp_99', { isGroup: true, groupId: 99 });
    expect(container.querySelector('textarea').disabled).toBe(true);
    expect(container.querySelector('[aria-label="会话操作"]')).toBeNull();
    // A copy reads as an ordinary conversation. The provenance record still
    // drives the disabled composer above, but it is no longer shown as a banner:
    // "复制自 grp_..." only surfaced an internal id the user cannot act on.
    expect(container.querySelector('.cc-fork-provenance')).toBeNull();
    expect(container.textContent).not.toContain('复制自');
    expect(container.textContent).toContain('暂不能发送消息');
    expect(api.sendMessage).not.toHaveBeenCalled();
  });

  it('loads around a search result, highlights its anchor, and returns to search', async () => {
    const onBackToSearch = vi.fn();
    api.getMessages.mockResolvedValueOnce({
      messages: [{
        id: 42,
        seq_id: 42,
        topic_id: 'p2p_1_2',
        from_uid: 2,
        type: 'text',
        content: 'target search result',
        created_at: '2026-07-30T12:00:00Z',
      }],
    });

    await mountTopic(root, 'p2p_1_2', {
      messageLocationRequest: { topicId: 'p2p_1_2', messageId: 42, requestId: 1 },
      onBackToSearch,
    });

    expect(api.getMessages).toHaveBeenCalledWith(
      'p2p_1_2',
      expect.any(Number),
      0,
      false,
      0,
      expect.objectContaining({ aroundId: 42, signal: expect.any(AbortSignal) }),
    );
    const anchor = container.querySelector('[data-search-message-id="42"]');
    expect(anchor).not.toBeNull();
    expect(anchor.classList.contains('cc-message-search-hit')).toBe(true);
    expect(anchor.scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' });

    const backButton = [...container.querySelectorAll('button')]
      .find((button) => button.textContent.includes('返回搜索结果'));
    await act(async () => backButton.click());
    expect(onBackToSearch).toHaveBeenCalledTimes(1);
  });

  it('locates a workbench source in the normal conversation layout', async () => {
    api.getMessages.mockResolvedValueOnce({ messages: [{
      id: 42, seq_id: 42, topic_id: 'p2p_1_2', from_uid: 2, type: 'text',
      content: 'workbench source', created_at: '2026-07-30T12:00:00Z',
    }] });
    await mountTopic(root, 'p2p_1_2', {
      messageLocationRequest: { topicId: 'p2p_1_2', messageId: 42, requestId: 1, origin: 'personal-home' },
      onBackToSearch: vi.fn(),
    });

    const anchor = container.querySelector('[data-search-message-id="42"]');
    expect(anchor.classList.contains('cc-message-workbench-hit')).toBe(true);
    expect(anchor.classList.contains('cc-message-search-hit')).toBe(false);
    expect(anchor.scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' });
    expect(container.querySelector('.cc-search-return')).toBeNull();
  });

  it('opens the latest history from a workbench source with newer messages', async () => {
    const message = (id, content) => ({ id, seq_id: id, topic_id: 'p2p_1_2', from_uid: 2, type: 'text',
      content, created_at: '2026-07-30T12:00:00Z' });
    api.getMessages
      .mockResolvedValueOnce({ messages: [message(42, 'original attachment')], has_newer: true })
      .mockResolvedValueOnce({ messages: [message(90, 'latest conversation reply')] });
    await mountTopic(root, 'p2p_1_2', {
      messageLocationRequest: { topicId: 'p2p_1_2', messageId: 42, requestId: 1, origin: 'personal-home' },
    });

    const button = container.querySelector('.cc-workbench-history-latest button');
    expect(button?.textContent).toBe('查看最新消息');
    await act(async () => button.click());
    expect(container.querySelector('.v3-timeline [data-search-message-id="90"]')).not.toBeNull();
    expect(container.querySelector('.cc-workbench-history-latest')).toBeNull();
    expect(container.querySelector('.cc-message-workbench-hit')).toBeNull();
  });

  it('keeps live deliveries across a delayed jump to latest without leaking the old window', async () => {
    const topic = 'p2p_1_2';
    const around = deferred();
    const latest = deferred();
    const receive = seq => wsHandler({ data: { topic, from: 'usr2', seq_id: seq, content: '实时' + seq } });
    const message = id => ({ id, seq_id: id, topic_id: topic, from_uid: 2, type: 'text', content: '历史' + id });
    const rows = () => [...container.querySelectorAll('.v3-timeline [data-search-message-id]')]
      .map(node => node.getAttribute('data-search-message-id'));
    api.getMessages.mockReturnValueOnce(around.promise).mockReturnValueOnce(latest.promise);
    await mountTopic(root, topic, {
      messageLocationRequest: { topicId: topic, messageId: 42, requestId: 1, origin: 'personal-home' },
    });
    await act(async () => receive(91));
    await act(async () => { around.resolve({ messages: [message(42)], has_newer: true }); await flushPromises(); });
    expect(rows()).toEqual(['42']);
    await act(async () => container.querySelector('.cc-workbench-history-latest button').click());
    await act(async () => { receive(92); receive(93); });
    await act(async () => { latest.resolve({ messages: [message(90)] }); await flushPromises(); });
    expect(rows()).toEqual(['90', '91', '92', '93']);
  });

  describe('scrolling forward from a saved history window', () => {
    afterEach(() => { api.getMessages.mockReset(); });
    const topic = 'p2p_1_2';
    const location = { messageLocationRequest: { topicId: topic, messageId: 40, requestId: 1, origin: 'personal-home' } };
    const page = (ids, has_newer = true) => ({
      messages: ids.map(id => ({ id, seq_id: id, topic_id: topic, from_uid: id % 2 ? 1 : 2,
        type: 'text', content: '记录' + id })),
      has_more: false, has_newer,
    });
    const ids = () => [...container.querySelectorAll('.v3-timeline [data-search-message-id]')]
      .map(el => Number(el.dataset.searchMessageId));
    const latest = () => container.querySelector('.cc-workbench-history-latest button');
    const scroll = async (timeline, top) => act(async () => {
      Simulate.wheel(timeline, { deltaY: top - timeline.scrollTop });
      timeline.scrollTop = top;
      Simulate.scroll(timeline);
      await flushPromises();
    });

    it('keeps the restored row, appends overlapping pages once, then follows the real end', async () => {
      const next = deferred();
      api.getMessages.mockResolvedValueOnce(page([40, 41, 42]))
        .mockResolvedValueOnce({ messages: [] })
        .mockResolvedValueOnce(page([40, 41, 42]))
        .mockReturnValueOnce(next.promise)
        .mockResolvedValueOnce(page([43, 44, 45, 46], false));
      await mountTopic(root, topic, location);
      const timeline = container.querySelector('.v3-timeline');
      let height = 1500;
      Object.defineProperties(timeline, {
        scrollHeight: { configurable: true, get: () => height },
        clientHeight: { configurable: true, value: 500 },
      });
      await scroll(timeline, 500);
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      await mountTopic(root, 'p2p_1_3');
      // jsdom does not clamp scrollTop when the second conversation empties the timeline.
      timeline.scrollTop = 0;
      await mountTopic(root, topic);
      expect(api.getMessages.mock.calls.at(-1)[5].aroundId).toBe(40);
      expect(latest()).toBeTruthy();
      await scroll(timeline, 905);
      await scroll(timeline, 1000);
      expect(api.getMessages.mock.calls.filter(call => call[5]?.aroundId === 42)).toHaveLength(1);
      height = 2500;
      await act(async () => { next.resolve(page([41, 42, 43, 44])); await flushPromises(); });
      expect(ids()).toEqual([40, 41, 42, 43, 44]);
      expect(timeline.scrollTop).toBe(1000);
      await scroll(timeline, 2000);
      expect(api.getMessages.mock.calls.at(-1)[5].aroundId).toBe(44);
      expect(ids()).toEqual([40, 41, 42, 43, 44, 45, 46]);
      expect(latest()).toBeNull();
      expect(updateTopicSeq).toHaveBeenCalledWith(topic, 46);
    });

    it('fills short windows without a scrollbar and stops on a non-advancing cursor', async () => {
      const initial = deferred();
      api.getMessages.mockReturnValueOnce(initial.promise)
        .mockResolvedValueOnce(page([40, 41]))
        .mockResolvedValueOnce(page([40, 41]))
        .mockResolvedValueOnce(page([41, 42], false));
      await mountTopic(root, topic, location);
      const timeline = container.querySelector('.v3-timeline');
      Object.defineProperties(timeline, {
        scrollHeight: { configurable: true, value: 500 },
        clientHeight: { configurable: true, value: 500 },
      });
      await act(async () => { initial.resolve(page([40])); await flushPromises(); });
      expect(ids()).toEqual([40, 41]);
      expect(api.getMessages.mock.calls.map(call => call[5]?.aroundId)).toEqual([40, 40, 41]);
      const more = [...timeline.querySelectorAll('button')].find(button => button.textContent === '继续加载');
      await act(async () => more.click());
      expect(ids()).toEqual([40, 41, 42]);
      expect(latest()).toBeNull();
    });

    it('allows retry after a network failure without skipping rows or losing a live reply', async () => {
      const next = deferred();
      api.getMessages.mockResolvedValueOnce(page([40, 41]))
        .mockRejectedValueOnce(new Error('offline'))
        .mockReturnValueOnce(next.promise);
      await mountTopic(root, topic, location);
      const timeline = container.querySelector('.v3-timeline');
      Object.defineProperties(timeline, {
        scrollHeight: { configurable: true, value: 1500 },
        clientHeight: { configurable: true, value: 500 },
      });
      await scroll(timeline, 1000);
      expect(ids()).toEqual([40, 41]);
      const more = [...timeline.querySelectorAll('button')].find(button => button.textContent === '继续加载');
      await act(async () => more.click());
      expect(api.getMessages.mock.calls.map(call => call[5]?.aroundId)).toEqual([40, 41, 41]);
      await act(async () => wsHandler({ data: { topic, from: 'usr2', seq_id: 44, content: '实时回复' } }));
      await act(async () => { next.resolve(page([41, 42, 43], false)); await flushPromises(); });
      expect(ids()).toEqual([40, 41, 42, 43, 44]);
      expect(latest()).toBeNull();
    });

    it.each(['switch', 'latest'])('discards a delayed next page after a %s navigation', async destination => {
      const next = deferred();
      api.getMessages.mockResolvedValueOnce(page([40, 41]))
        .mockReturnValueOnce(next.promise)
        .mockResolvedValueOnce(page([80], false));
      await mountTopic(root, topic, location);
      const timeline = container.querySelector('.v3-timeline');
      Object.defineProperties(timeline, {
        scrollHeight: { configurable: true, value: 1500 },
        clientHeight: { configurable: true, value: 500 },
      });
      await scroll(timeline, 1000);
      const request = api.getMessages.mock.calls.at(-1)[5];
      expect(request.aroundId).toBe(41);
      if (destination === 'switch') await mountTopic(root, 'p2p_1_3');
      else await act(async () => latest().click());
      expect(request.signal.aborted).toBe(true);
      await act(async () => { next.resolve(page([41, 42], false)); await flushPromises(); });
      expect(ids()).toEqual([80]);
      expect(latest()).toBeNull();
    });
  });

  it('retries the same workbench message after a transient history failure', async () => {
    api.getMessages.mockRejectedValueOnce(Object.assign(new Error('busy'), { status: 503 }))
      .mockResolvedValueOnce({ messages: [{ id: 42, seq_id: 42, topic_id: 'p2p_1_2', from_uid: 2,
        type: 'text', content: 'source attachment', created_at: '2026-07-30T12:00:00Z' }], has_newer: true });
    await mountTopic(root, 'p2p_1_2', {
      messageLocationRequest: { topicId: 'p2p_1_2', messageId: 42, requestId: 1, origin: 'personal-home' },
    });
    await act(async () => container.querySelector('.v3-history-retry').click());
    expect(api.getMessages.mock.calls.at(-1)[5].aroundId).toBe(42);
    expect(container.querySelector('.cc-workbench-history-latest')).toBeTruthy();
  });

  it('shows the latest history when the original workbench message is missing', async () => {
    api.getMessages
      .mockRejectedValueOnce(Object.assign(new Error('message not found'), { status: 404 }))
      .mockResolvedValueOnce({ messages: [{ id: 90, seq_id: 90, topic_id: 'p2p_1_2', from_uid: 2, type: 'text',
        content: 'latest conversation reply', created_at: '2026-07-30T12:00:00Z' }] });
    await mountTopic(root, 'p2p_1_2', {
      messageLocationRequest: { topicId: 'p2p_1_2', messageId: 42, requestId: 1, origin: 'personal-home' },
    });

    const timeline = container.querySelector('.v3-timeline');
    expect(timeline.querySelector('[data-search-message-id="90"]')).not.toBeNull();
    expect(timeline.textContent).toContain('原消息已无法定位，已显示最新聊天记录。');
    expect(container.querySelector('.cc-workbench-history-latest')).toBeNull();
  });

  describe('structured app-open catalogue recovery', () => {
    const app = { id: 'handoff-demo', title: 'Handoff demo', url: 'https://artifact.catsco.cc/handoff-demo/' };
    const data = { topic: 'p2p_1_440', from: 'usr440', seq: 9801, type: 'text', content: 'Application request',
      metadata: { app_open: { contract_version: 'catsco.app-open.v2', app_id: 'handoff-demo', agent_uid: 440,
        handoff: { request_id: 'recovery-9801', topic_id: 'p2p_1_440', action: 'initialize', parameters: {}, expires_at: Date.now() + 240000 } } } };
    async function setup() {
      api.getAgents.mockResolvedValue({ agents: [{ uid: 440, topic_id: data.topic, is_bot: true, account_type: 'bot', cloud_artifacts_enabled: true }] });
      api.listArtifactApps.mockResolvedValue({ apps: [] });
    resetArtifactV2ProbeCache();
    api.listArtifactV2Apps.mockRejectedValue(Object.assign(new Error('not found'), { status: 404 }));
      await mountTopic(root, data.topic);
      await act(async () => { await flushPromises(); });
      api.listArtifactApps.mockClear();
    }
    async function deliver() {
      await act(async () => { wsHandler({ data }); await flushPromises(); });
    }
    it('delivers structured handoff through the conversation panel and accepts a second request', async () => {
      await setup();
      api.listArtifactApps.mockResolvedValue({ apps: [app] });
      api.requestArtifactLaunch
        .mockResolvedValueOnce({ launch_url: 'https://artifact.catsco.cc/_launch/history-audit-first' })
        .mockResolvedValueOnce({ launch_url: 'https://artifact.catsco.cc/_launch/history-audit-second' });
      let residentFrame;
      let residentSrc;
      let post;
      for (const [index, requestId] of ['wired-request-9801', 'wired-request-9802'].entries()) {
        const request = { ...data, seq: 9901 + index, metadata: { app_open: {
          ...data.metadata.app_open, handoff: { ...data.metadata.app_open.handoff,
            request_id: requestId, parameters: { data_path: `/data/input-${index}` } },
        } } };
        post?.mockClear();
        await act(async () => { wsHandler({ data: request }); await flushPromises(); });
        const frame = container.querySelector('iframe');
        expect(frame).not.toBeNull();
        // The app_open names an application this conversation's Agent is asking
        // to open, so the lookup asks that Agent's window rather than the
        // caller's own catalogue.
        expect(api.listArtifactApps).toHaveBeenCalledWith(440, { agentWindow: true });
        if (index === 0) {
          residentFrame = frame;
          residentSrc = frame.src;
          post = vi.spyOn(frame.contentWindow, 'postMessage');
          await act(async () => { Simulate.load(frame); await flushPromises(); });
        } else {
          expect(frame).toBe(residentFrame);
          expect(frame.src).toBe(residentSrc);
        }
        expect(api.requestArtifactLaunch).toHaveBeenCalledTimes(1);
        const hello = post.mock.calls.map(call => call[0]).find(message => message.type === 'hello');
        expect(hello).toEqual(expect.objectContaining({ protocol: 'catsco.app-handoff.v1', request_id: requestId }));
        await act(async () => window.dispatchEvent(new MessageEvent('message', {
          origin: 'https://artifact.catsco.cc', source: frame.contentWindow,
          data: { ...hello, type: 'ready', schema: { data_path: { type: 'path' } } },
        })));
        expect(post.mock.calls.map(call => call[0])).toContainEqual(expect.objectContaining({
          type: 'handoff', request_id: requestId, parameters: { data_path: `/data/input-${index}` },
        }));
        expect(JSON.stringify({ ...localStorage })).not.toContain(`/data/input-${index}`);
        expect(JSON.stringify({ ...sessionStorage })).not.toContain(`/data/input-${index}`);
      }
    });
    it.each(['topic', 'auth'])('stops a wired handshake on %s change without reloading the resident frame', async (change) => {
      await setup();
      api.listArtifactApps.mockResolvedValue({ apps: [app] });
      api.requestArtifactLaunch.mockResolvedValue({ launch_url: 'https://artifact.catsco.cc/_launch/lifecycle' });
      const request = { ...data, seq: 9950, metadata: { app_open: {
        ...data.metadata.app_open, handoff: { ...data.metadata.app_open.handoff,
          request_id: `lifecycle-${change}-9950`, parameters: { data_path: '/data/lifecycle' } },
      } } };
      await act(async () => { wsHandler({ data: request }); await flushPromises(); });
      const frame = container.querySelector('iframe');
      const post = vi.spyOn(frame.contentWindow, 'postMessage');
      await act(async () => Simulate.load(frame));
      const hello = post.mock.calls[0][0];
      if (change === 'topic') await mountTopic(root, 'p2p_1_3');
      else await act(async () => { window.dispatchEvent(new Event('cc:auth-changed')); await flushPromises(); });
      await act(async () => window.dispatchEvent(new MessageEvent('message', {
        origin: 'https://artifact.catsco.cc', source: frame.contentWindow,
        data: { ...hello, type: 'ready', schema: { data_path: { type: 'path' } } },
      })));
      expect(post.mock.calls.map(call => call[0].type)).toEqual(['hello']);
      if (change === 'topic') {
        expect(container.querySelector('iframe')).toBe(frame);
        await mountTopic(root, data.topic);
        expect(container.querySelector('iframe')).toBe(frame);
        await act(async () => Simulate.load(frame));
        expect(post).toHaveBeenCalledTimes(1);
        expect(api.requestArtifactLaunch).toHaveBeenCalledTimes(1);
      }
    });
    it('reports the actual catalogue error and permits a duplicate to recover, then deduplicates delivery', async () => {
      await setup();
      api.listArtifactApps.mockRejectedValueOnce(new Error('catalogue permission denied'));
      await deliver();
      expect(feedbackNotify).toHaveBeenCalledWith(expect.objectContaining({ tone: 'error', message: 'catalogue permission denied' }));
      expect(container.querySelector('.cloud-artifacts-panel')).toBeNull();
      api.listArtifactApps.mockResolvedValue({ apps: [app] });
      await deliver();
      expect(container.querySelector('.cloud-artifacts-panel')).not.toBeNull();
      api.listArtifactApps.mockClear();
      await deliver();
      expect(api.listArtifactApps).not.toHaveBeenCalled();
    });
    it('keeps a pending lookup alive after clearing pending state and coalesces duplicates', async () => {
      await setup();
      let resolve;
      api.listArtifactApps.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
      await deliver();
      await deliver();
      expect(api.listArtifactApps).toHaveBeenCalledTimes(1);
      api.listArtifactApps.mockResolvedValue({ apps: [app] });
      await act(async () => { resolve({ apps: [app] }); await flushPromises(); });
      expect(container.querySelector('.cloud-artifacts-panel')).not.toBeNull();
    });
    it('cancels a catalogue lookup when the authenticated session changes', async () => {
      await setup();
      let resolve;
      api.listArtifactApps.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
      await deliver();
      await act(async () => { window.dispatchEvent(new Event('cc:auth-changed')); await flushPromises(); });
      api.listArtifactApps.mockResolvedValue({ apps: [app] });
      await act(async () => { resolve({ apps: [app] }); await flushPromises(); });
      expect(container.querySelector('.cloud-artifacts-panel')).toBeNull();
      await deliver();
      expect(container.querySelector('.cloud-artifacts-panel')).not.toBeNull();
    });
    it('cancels on topic change without consuming the undelivered request', async () => {
      await setup();
      let resolve;
      api.listArtifactApps.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
      await deliver();
      await mountTopic(root, 'p2p_1_3');
      await act(async () => { resolve({ apps: [app] }); await flushPromises(); });
      expect(container.querySelector('.cloud-artifacts-panel')).toBeNull();
      await mountTopic(root, data.topic);
      await act(async () => { await flushPromises(); });
      expect(container.querySelector('.cloud-artifacts-panel')).toBeNull();
      api.listArtifactApps.mockResolvedValue({ apps: [app] });
      await deliver();
      expect(container.querySelector('.cloud-artifacts-panel')).not.toBeNull();
    });
  });

  it('shows the Wiki entry in a bot conversation only when the service is configured', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
    api.getGroupInfo.mockResolvedValue({
      group: { id: 9, name: '助手会话', kind: 'standard' },
      members: [{ user_id: 1 }, { user_id: 2, is_bot: true }],
    });
    const props = {
      isGroup: true,
      groupId: 9,
      renderTopBar: (actions) => <div>{actions}</div>,
    };
    const wikiButton = () => container.querySelector('button[aria-label="记忆"]');

    await mountTopic(root, 'grp_9', props);
    expect(wikiButton()).toBeNull();

    await mountTopic(root, 'grp_9', { ...props, wikiMemoryEnabled: true });
    expect(wikiButton()).not.toBeNull();
    await act(async () => Simulate.click(wikiButton()));
    const handle = container.querySelector('[aria-label="调整记忆侧栏宽度"]');
    expect(handle).not.toBeNull();
    const width = () => parseInt(container.querySelector('.v3-message-workspace').style.getPropertyValue('--v3-file-preview-width'), 10);
    const originalWidth = width();
    await act(async () => Simulate.keyDown(handle, { key: 'ArrowLeft' }));
    expect(width()).toBe(originalWidth + 40);
  });

  it('selects existing conversation messages and exports a branded sharing image', async () => {
    api.getMessages.mockResolvedValueOnce({
      messages: [
        {
          id: 101,
          seq_id: 101,
          topic_id: 'p2p_1_2',
          from_uid: 1,
          type: 'text',
          content: '请整理本周项目进度',
          created_at: '2026-08-13T02:00:00Z',
        },
        {
          id: 102,
          seq_id: 102,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          type: 'text',
          content_blocks: [
            { type: 'text', text: '已经整理完成，附件如下。' },
            { type: 'file', payload: { name: 'weekly-brief.pdf' } },
          ],
          created_at: '2026-08-13T02:01:00Z',
        },
      ],
    });
    const previousTheme = document.documentElement.dataset.theme;
    const previousLiquidVariant = document.documentElement.dataset.liquidVariant;
    document.documentElement.dataset.theme = 'liquid';
    document.documentElement.dataset.liquidVariant = 'green';

    try {
      await mountTopic(root, 'p2p_1_2', {
        topicName: '项目周报',
      });
      await act(async () => { await flushPromises(); });

      const shareTrigger = container.querySelector('.mock-chat-message[data-message-id="102"] .mock-create-conversation-share');
      await act(async () => {
        shareTrigger.click();
        await Promise.resolve();
      });

      const toolbar = container.querySelector('[aria-label="对话分享图选择"]');
      expect(toolbar?.textContent).toContain('已选 1 条');
      expect(container.querySelectorAll('.cc-message-search-hit')).toHaveLength(0);

      const selectableCards = container.querySelectorAll('.cc-message-anchor.is-conversation-share-selectable');
      expect(selectableCards).toHaveLength(2);
      expect(selectableCards[1].classList.contains('is-conversation-share-selected')).toBe(true);
      const selectableToggles = container.querySelectorAll('button[aria-label^="选择消息"]');
      expect(selectableToggles).toHaveLength(1);

      const generateButton = [...toolbar.querySelectorAll('button')]
        .find((button) => button.textContent.includes('生成分享图'));
      generateButton.focus();
      await act(async () => {
        generateButton.click();
        await flushPromises();
      });
      expect(renderConversationShareImage).toHaveBeenCalledWith(expect.objectContaining({
        topicName: '项目周报',
        theme: 'liquid-green',
        items: [expect.objectContaining({
          senderName: '项目周报',
          message: expect.objectContaining({ id: 102 }),
        })],
      }));

      const preview = document.body.querySelector('[role="dialog"][aria-labelledby="conversation-share-preview-title"]');
      expect(preview?.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,catsco-share');
      const closeButton = preview.querySelector('button[aria-label="关闭分享图预览"]');
      expect(document.activeElement).toBe(closeButton);
      const downloadButton = [...preview.querySelectorAll('button')]
        .find((button) => button.textContent.includes('下载 PNG'));
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'Tab',
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }));
      });
      expect(document.activeElement).toBe(downloadButton);
      await act(async () => {
        downloadButton.click();
        await flushPromises();
      });
      expect(downloadConversationShareImage).toHaveBeenCalledWith('data:image/png;base64,catsco-share');
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }));
        await flushPromises();
      });
      expect(document.body.querySelector('[role="dialog"][aria-labelledby="conversation-share-preview-title"]')).toBeNull();
      expect(document.activeElement).toBe(generateButton);
    } finally {
      if (previousTheme) document.documentElement.dataset.theme = previousTheme;
      else delete document.documentElement.dataset.theme;
      if (previousLiquidVariant) document.documentElement.dataset.liquidVariant = previousLiquidVariant;
      else delete document.documentElement.dataset.liquidVariant;
    }
  });

  it('allows up to 50 messages and rejects the 51st selection', async () => {
    api.getMessages.mockResolvedValueOnce({
      messages: Array.from({ length: 51 }, (_, index) => ({
        id: index + 1,
        seq_id: index + 1,
        topic_id: 'p2p_1_2',
        from_uid: index % 2 === 0 ? 1 : 2,
        type: 'text',
        content: `消息 ${index + 1}`,
      })),
    });
    await mountTopic(root, 'p2p_1_2');
    await act(async () => { await flushPromises(); });

    await act(async () => {
      container.querySelector('.mock-chat-message[data-message-id="1"] .mock-create-conversation-share').click();
      await Promise.resolve();
    });

    const toolbar = container.querySelector('[aria-label="对话分享图选择"]');
    const toggles = container.querySelectorAll('.cc-conversation-share-message-toggle');
    expect(toggles).toHaveLength(51);

    await act(async () => {
      for (let index = 1; index < 50; index += 1) {
        toggles[index].click();
      }
    });
    expect(toolbar?.textContent).toContain('已选 50 条');

    await act(async () => toggles[50].click());
    expect(toolbar?.textContent).toContain('已选 50 条');
    expect(toolbar?.textContent).toContain('一次最多选择 50 条消息。');
  });

  it('previews and downloads every generated share-image page', async () => {
    api.getMessages.mockResolvedValueOnce({
      messages: [{
        id: 201,
        seq_id: 201,
        topic_id: 'p2p_1_2',
        from_uid: 2,
        type: 'text',
        content: '一条较长的消息',
      }],
    });
    renderConversationShareImage.mockResolvedValueOnce({
      dataUrl: 'data:image/png;base64,page-one',
      pages: [
        { dataUrl: 'data:image/png;base64,page-one', width: 720, height: 9600, page: 1, total: 2 },
        { dataUrl: 'data:image/png;base64,page-two', width: 720, height: 2200, page: 2, total: 2 },
      ],
    });

    await mountTopic(root, 'p2p_1_2');
    await act(async () => { await flushPromises(); });

    const shareTrigger = container.querySelector('.mock-create-conversation-share');
    await act(async () => shareTrigger.click());
    const toolbar = container.querySelector('[aria-label="对话分享图选择"]');
    const generateButton = [...toolbar.querySelectorAll('button')]
      .find((button) => button.textContent.includes('生成分享图'));
    await act(async () => {
      generateButton.click();
      await flushPromises();
    });

    const preview = document.body.querySelector('[role="dialog"][aria-labelledby="conversation-share-preview-title"]');
    expect(preview?.textContent).toContain('共 2 张');
    expect(preview?.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,page-one');

    const nextButton = preview.querySelector('button[aria-label="查看下一张分享图"]');
    await act(async () => nextButton.click());
    expect(preview?.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,page-two');

    const downloadAllButton = [...preview.querySelectorAll('button')]
      .find((button) => button.textContent.includes('下载全部图片（ZIP）'));
    expect(downloadAllButton?.textContent).toBe('下载全部图片（ZIP）');
    await act(async () => {
      downloadAllButton.click();
      await flushPromises();
    });
    expect(downloadConversationShareImages).toHaveBeenCalledWith([
      'data:image/png;base64,page-one',
      'data:image/png;base64,page-two',
    ]);
  });

  it('labels multi-page mobile sharing as a system share action', async () => {
    api.getMessages.mockResolvedValueOnce({
      messages: [{
        id: 202,
        seq_id: 202,
        topic_id: 'p2p_1_2',
        from_uid: 2,
        type: 'text',
        content: '两张分享图',
      }],
    });
    isMobileConversationShareBrowser.mockReturnValue(true);
    renderConversationShareImage.mockResolvedValueOnce({
      dataUrl: 'data:image/png;base64:page-one',
      pages: [
        { dataUrl: 'data:image/png;base64:page-one', width: 720, height: 1200, page: 1, total: 2 },
        { dataUrl: 'data:image/png;base64:page-two', width: 720, height: 1200, page: 2, total: 2 },
      ],
    });

    await mountTopic(root, 'p2p_1_2');
    await act(async () => { await flushPromises(); });
    await act(async () => container.querySelector('.mock-create-conversation-share').click());

    const toolbar = container.querySelector('[aria-label="对话分享图选择"]');
    const generateButton = [...toolbar.querySelectorAll('button')]
      .find((button) => button.textContent.includes('生成分享图'));
    await act(async () => {
      generateButton.click();
      await flushPromises();
    });

    const preview = document.body.querySelector('[role="dialog"][aria-labelledby="conversation-share-preview-title"]');
    expect([...preview.querySelectorAll('button')]
      .find((button) => button.textContent.includes('系统分享全部图片'))?.textContent)
      .toBe('系统分享全部图片');
  });

  it('shows a visible recovery message when image saving cannot start', async () => {
    api.getMessages.mockResolvedValueOnce({
      messages: [{
        id: 301,
        seq_id: 301,
        topic_id: 'p2p_1_2',
        from_uid: 2,
        type: 'text',
        content: '请保存这张分享图',
      }],
    });
    downloadConversationShareImage.mockResolvedValueOnce(false);

    await mountTopic(root, 'p2p_1_2');
    await act(async () => { await flushPromises(); });
    await act(async () => container.querySelector('.mock-create-conversation-share').click());

    const toolbar = container.querySelector('[aria-label="对话分享图选择"]');
    const generateButton = [...toolbar.querySelectorAll('button')]
      .find((button) => button.textContent.includes('生成分享图'));
    await act(async () => {
      generateButton.click();
      await flushPromises();
    });

    const preview = document.body.querySelector('[role="dialog"][aria-labelledby="conversation-share-preview-title"]');
    const downloadButton = [...preview.querySelectorAll('button')]
      .find((button) => button.textContent.includes('下载 PNG'));
    await act(async () => {
      downloadButton.click();
      await flushPromises();
    });

    expect(preview?.textContent).toContain('无法启动图片保存。请在新标签页中打开图片后，使用浏览器的保存功能。');
    const manualSaveButton = [...preview.querySelectorAll('button')]
      .find((button) => button.textContent.includes('在新标签页打开图片'));
    await act(async () => {
      manualSaveButton.click();
    });
    expect(openConversationShareImageForManualSave).toHaveBeenCalledWith('data:image/png;base64,catsco-share');
  });

  it('keeps /clear selected and leaves legacy saved prompts untouched', async () => {
    const key = 'catsco.saved-prompts.v1.' + user.uid;
    const saved = JSON.stringify([{ id: 'mine', label: 'clear 素材', text: '先列出可清理的素材' }]);
    localStorage.setItem(key, saved);

    await mountTopic(root, 'p2p_1_2');
    const textarea = container.querySelector('textarea.v3-composer-input');
    await act(async () => typeDraft(textarea, '/clear'));

    const palette = container.querySelector('[role="listbox"][aria-label="可用命令"]');
    expect(palette.querySelector('[aria-selected="true"]').textContent).toContain('/clear');
    expect(palette.textContent).not.toContain('clear 素材');
    expect(localStorage.getItem(key)).toBe(saved);
    expect(api.sendMessage).not.toHaveBeenCalled();
  });

  it('preserves unsent drafts per topic when switching topics', async () => {
    await mountTopic(root, 'p2p_1_2');

    const firstTextarea = container.querySelector('textarea.v3-composer-input');
    await act(async () => {
      typeDraft(firstTextarea, 'keep this draft');
    });

    expect(firstTextarea.value).toBe('keep this draft');

    await mountTopic(root, 'p2p_1_3');

    const secondTextarea = container.querySelector('textarea.v3-composer-input');
    expect(secondTextarea.value).toBe('');

    await act(async () => {
      typeDraft(secondTextarea, 'another draft');
    });

    await mountTopic(root, 'p2p_1_2');

    expect(container.querySelector('textarea.v3-composer-input').value).toBe('keep this draft');

    await mountTopic(root, 'p2p_1_3');

    expect(container.querySelector('textarea.v3-composer-input').value).toBe('another draft');
  });

  it('restores an unsent draft after returning from SkillHub', async () => {
    const composerDraftStore = {
      inputDrafts: new Map(),
      structuredMentionDrafts: new Map(),
      attachmentDrafts: new Map(),
    };

    await mountTopic(root, 'p2p_1_2', { composerDraftStore });

    const textarea = container.querySelector('textarea.v3-composer-input');
    await act(async () => {
      typeDraft(textarea, 'keep this draft while browsing skills');
    });

    await act(async () => {
      root.render(<main data-testid="skillhub-view">SkillHub</main>);
      await Promise.resolve();
    });

    await mountTopic(root, 'p2p_1_2', { composerDraftStore });

    expect(container.querySelector('textarea.v3-composer-input').value)
      .toBe('keep this draft while browsing skills');
  });

  it('persists a real composer draft as soon as its text changes', async () => {
    const composerDraftStore = {
      inputDrafts: new Map(),
      structuredMentionDrafts: new Map(),
      attachmentDrafts: new Map(),
      persist: vi.fn(),
    };

    await mountTopic(root, 'p2p_1_2', { composerDraftStore });

    const textarea = container.querySelector('textarea.v3-composer-input');
    await act(async () => {
      typeDraft(textarea, 'persist this before opening SkillHub');
    });

    expect(composerDraftStore.inputDrafts.get('p2p_1_2'))
      .toBe('persist this before opening SkillHub');
    expect(composerDraftStore.persist).toHaveBeenCalled();
  });

  it('reflects a shared-store clear in a composer that is already mounted', async () => {
    const composerDraftStore = createComposerDraftStore('messages-subscription-test');
    await mountTopic(root, 'p2p_1_2', { composerDraftStore });
    const textarea = container.querySelector('textarea.v3-composer-input');

    await act(async () => {
      typeDraft(textarea, '待清除的对话草稿');
      await Promise.resolve();
    });
    expect(textarea.value).toBe('待清除的对话草稿');

    await act(async () => {
      writeComposerInputDraft(composerDraftStore, 'p2p_1_2', '');
      await Promise.resolve();
    });

    expect(textarea.value).toBe('');
  });

  it('does not let an old upload resurrect a sent conversation draft', async () => {
    const attachmentDrafts = new Map();
    const inputDrafts = new Map();
    const composerDraftStore = {
      inputDrafts,
      structuredMentionDrafts: new Map(),
      attachmentDrafts,
      persist: vi.fn(),
    };
    let resolveUpload;
    api.uploadFile.mockReturnValueOnce(new Promise((resolve) => {
      resolveUpload = resolve;
    }));

    const image = new File(['draft image'], 'draft.png', { type: 'image/png' });
    await mountTopic(root, 'p2p_1_2', { composerDraftStore });
    const imageInput = container.querySelector('input[type="file"]');
    await act(async () => {
      Simulate.change(imageInput, {
        target: {
          files: [image],
          value: 'C:\\fakepath\\draft.png',
        },
      });
      await Promise.resolve();
    });
    await vi.waitFor(() => expect(api.uploadFile).toHaveBeenCalledTimes(1));

    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await mountTopic(root, 'p2p_1_2', { composerDraftStore });

    const textarea = container.querySelector('textarea.v3-composer-input');
    await act(async () => {
      typeDraft(textarea, '发送后不恢复旧附件');
      await Promise.resolve();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="发送"]'));
      await flushPromises();
    });
    await vi.waitFor(() => expect(api.sendMessage).toHaveBeenCalledTimes(1));

    expect(inputDrafts.get('p2p_1_2')).toBeUndefined();
    expect(attachmentDrafts.get('p2p_1_2')).toBeUndefined();

    await act(async () => {
      resolveUpload({
        file_key: 'draft.png',
        url: '/uploads/images/draft.png',
        name: image.name,
        size: image.size,
        mime_type: image.type,
      });
      await flushPromises();
    });

    expect(inputDrafts.get('p2p_1_2')).toBeUndefined();
    expect(attachmentDrafts.get('p2p_1_2')).toBeUndefined();
  });

  it('removes the current conversation draft after a successful send', async () => {
    const composerDraftStore = createComposerDraftStore('sent-conversation-draft');
    await mountTopic(root, 'p2p_1_2', { composerDraftStore });
    await act(async () => {
      typeDraft(container.querySelector('textarea.v3-composer-input'), '发送后清空');
      await Promise.resolve();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="发送"]'));
      await flushPromises();
    });
    await vi.waitFor(() => expect(api.sendMessage).toHaveBeenCalledTimes(1));

    expect(createComposerDraftStore('sent-conversation-draft').getInputDraft('p2p_1_2')).toBe('');
    expect(sessionStorage.getItem('catsco_composer_drafts:v1:sent-conversation-draft')).toBeNull();
    expect(localStorage.getItem('catsco_composer_drafts:v1:sent-conversation-draft')).toBeNull();
  });

  it('does not restore stale long-paste text after a newer send', async () => {
    const attachmentDrafts = new Map();
    const inputDrafts = new Map();
    const composerDraftStore = {
      inputDrafts,
      structuredMentionDrafts: new Map(),
      attachmentDrafts,
      persist: vi.fn(),
    };
    let rejectUpload;
    api.uploadFile.mockReturnValueOnce(new Promise((_resolve, reject) => {
      rejectUpload = reject;
    }));

    await mountTopic(root, 'p2p_1_2', { composerDraftStore });
    const oldTextarea = container.querySelector('textarea.v3-composer-input');
    pasteInto(oldTextarea, { text: '长文本'.repeat(1400) });
    await vi.waitFor(() => expect(api.uploadFile).toHaveBeenCalledTimes(1));

    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await mountTopic(root, 'p2p_1_2', { composerDraftStore });

    const textarea = container.querySelector('textarea.v3-composer-input');
    await act(async () => {
      typeDraft(textarea, '发送后不恢复旧粘贴文本');
      await Promise.resolve();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="发送"]'));
      await flushPromises();
    });
    await vi.waitFor(() => expect(api.sendMessage).toHaveBeenCalledTimes(1));

    await act(async () => {
      rejectUpload(new Error('upload cancelled'));
      await flushPromises();
    });

    expect(inputDrafts.get('p2p_1_2')).toBeUndefined();
    expect(attachmentDrafts.get('p2p_1_2')).toBeUndefined();
  });

  it('keeps a newer conversation draft written while the previous send is in flight', async () => {
    const inputDrafts = new Map();
    const composerDraftStore = {
      inputDrafts,
      structuredMentionDrafts: new Map(),
      attachmentDrafts: new Map(),
      persist: vi.fn(),
    };
    let resolveSend;
    api.sendMessage.mockReturnValueOnce(new Promise((resolve) => {
      resolveSend = resolve;
    }));

    await mountTopic(root, 'p2p_1_2', { composerDraftStore });
    await act(async () => {
      typeDraft(container.querySelector('textarea.v3-composer-input'), '第一条消息');
      await Promise.resolve();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="发送"]'));
      await Promise.resolve();
    });
    await vi.waitFor(() => expect(api.sendMessage).toHaveBeenCalledTimes(1));

    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await mountTopic(root, 'p2p_1_2', { composerDraftStore });
    await act(async () => {
      typeDraft(container.querySelector('textarea.v3-composer-input'), '发送期间的新消息');
      await Promise.resolve();
    });

    await act(async () => {
      resolveSend({ seq_id: 120 });
      await flushPromises();
    });

    expect(inputDrafts.get('p2p_1_2')).toBe('发送期间的新消息');
  });

  it('does not clear a newer draft written before an old send reaches its clear step', async () => {
    const composerDraftStore = draftWithPhoneUpload('send-delay');
    const { inputDrafts } = composerDraftStore;
    let resolveSend;
    let resolvePoll;
    api.getMobileUploadSession.mockReturnValueOnce(new Promise((resolve) => {
      resolvePoll = resolve;
    }));
    api.sendMessage.mockReturnValueOnce(new Promise((resolve) => {
      resolveSend = resolve;
    }));

    await mountTopic(root, 'p2p_1_2', { composerDraftStore });
    await act(async () => {
      typeDraft(container.querySelector('textarea.v3-composer-input'), '旧消息');
      await Promise.resolve();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="发送"]'));
      await Promise.resolve();
    });
    await vi.waitFor(() => expect(api.getMobileUploadSession).toHaveBeenCalledTimes(1));
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await mountTopic(root, 'p2p_1_2', { composerDraftStore });
    await act(async () => {
      typeDraft(container.querySelector('textarea.v3-composer-input'), '切换期间的新消息');
      await Promise.resolve();
    });
    await act(async () => {
      resolvePoll({ session_id: 'send-delay', files: [] });
      await Promise.resolve();
    });
    await vi.waitFor(() => expect(api.sendMessage).toHaveBeenCalledTimes(1));

    expect(inputDrafts.get('p2p_1_2')).toBe('切换期间的新消息');
    await act(async () => {
      resolveSend({ seq_id: 121 });
      await flushPromises();
    });
    expect(inputDrafts.get('p2p_1_2')).toBe('切换期间的新消息');
  });

  it('includes a phone upload that resolves while Send is waiting for the final poll', async () => {
    const composerDraftStore = draftWithPhoneUpload('send-file');
    const { attachmentDrafts } = composerDraftStore;
    const pendingPoll = deferred();
    api.getMobileUploadSession.mockReturnValueOnce(pendingPoll.promise);

    await mountTopic(root, 'p2p_1_2', { composerDraftStore });
    await act(async () => {
      typeDraft(container.querySelector('textarea.v3-composer-input'), '请把手机文件一起发送');
      await Promise.resolve();
    });
    await vi.waitFor(() => expect(api.getMobileUploadSession).toHaveBeenCalledTimes(1));

    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="发送"]'));
      await Promise.resolve();
    });
    expect(api.sendMessage).not.toHaveBeenCalled();

    await act(async () => {
      pendingPoll.resolve({
        session_id: 'send-file',
        files: [{
          file_key: 'phone-report.pdf',
          url: '/uploads/files/phone-report.pdf',
          name: 'phone-report.pdf',
          size: 42,
          type: 'file',
        }],
      });
      await flushPromises();
    });
    await vi.waitFor(() => expect(api.sendMessage).toHaveBeenCalledTimes(1));

    const payload = api.sendMessage.mock.calls[0][1];
    expect(payload.content_blocks).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'file',
        payload: expect.objectContaining({ file_key: 'phone-report.pdf' }),
      }),
    ]));
    expect(attachmentDrafts.get('p2p_1_2')).toBeUndefined();
  });

  it('keeps newer typing after a failed long paste completes across a remount', async () => {
    const inputDrafts = new Map();
    const composerDraftStore = {
      inputDrafts,
      structuredMentionDrafts: new Map(),
      attachmentDrafts: new Map(),
      phoneUploadSessions: new Map(),
      persist: vi.fn(),
    };
    const pendingUpload = deferred();
    api.uploadFile.mockReturnValueOnce(pendingUpload.promise);

    await mountTopic(root, 'p2p_1_2', { composerDraftStore });
    pasteInto(container.querySelector('textarea.v3-composer-input'), {
      text: '长文本'.repeat(1400),
    });
    await vi.waitFor(() => expect(api.uploadFile).toHaveBeenCalledTimes(1));

    await act(async () => root.unmount());
    root = createRoot(container);
    await mountTopic(root, 'p2p_1_2', { composerDraftStore });
    await act(async () => {
      typeDraft(container.querySelector('textarea.v3-composer-input'), '切换后继续输入的新草稿');
      await Promise.resolve();
    });

    await act(async () => {
      pendingUpload.reject(new Error('upload cancelled'));
      await flushPromises();
    });

    expect(inputDrafts.get('p2p_1_2')).toBe('切换后继续输入的新草稿');
    expect(container.querySelector('textarea.v3-composer-input').value)
      .toBe('切换后继续输入的新草稿');
  });

  it('resumes a persisted phone upload session after the composer remounts', async () => {
    const composerDraftStore = createComposerDraftStore('resume-upload');
    api.createMobileUploadSession.mockResolvedValueOnce({
      session_id: 'resume-file',
      upload_url: '/mobile-upload/resume-file',
    });

    await mountTopic(root, 'p2p_1_2', { composerDraftStore });
    await openPhoneUploadFromComposer(container);
    expect(api.getMobileUploadSession).toHaveBeenCalledWith('resume-file');

    await act(async () => root.unmount());
    root = createRoot(container);
    api.getMobileUploadSession.mockResolvedValueOnce({
      session_id: 'resume-file',
      files: [{
        file_key: 'resume-file.txt',
        url: '/uploads/files/resume-file.txt',
        name: 'resume-file.txt',
        size: 18,
        type: 'file',
      }],
    });
    const restoredStore = createComposerDraftStore('resume-upload');
    const { attachmentDrafts } = restoredStore;
    await mountTopic(root, 'p2p_1_2', { composerDraftStore: restoredStore });
    await vi.waitFor(() => expect(attachmentDrafts.get('p2p_1_2')).toHaveLength(1));
    expect(api.getMobileUploadSession).toHaveBeenNthCalledWith(2, 'resume-file');
    expect(api.createMobileUploadSession).toHaveBeenCalledTimes(1);

    expect(attachmentDrafts.get('p2p_1_2')[0].content.payload.file_key)
      .toBe('resume-file.txt');
  });

  it('adapts the composer placeholder to agent groups, agent chats, and human chats', async () => {
    api.getGroupInfo.mockResolvedValueOnce({
      members: [
        { user_id: 1, display_name: 'Me', account_type: 'human' },
        { user_id: 5, display_name: 'Teammate', account_type: 'human' },
        { user_id: 2, display_name: 'Design Agent', account_type: 'bot', is_bot: true },
      ],
      group: { id: 9, name: 'Mixed group', has_bot: true },
    });

    await mountTopic(root, 'grp_9', { isGroup: true, groupId: 9 });
    await act(async () => {
      await flushPromises();
    });
    expect(container.querySelector('textarea.v3-composer-input').placeholder)
      .toBe('输入消息，@机器人即可回复');

    api.getGroupInfo.mockResolvedValueOnce({
      members: [
        { user_id: 1, display_name: 'Me', account_type: 'human' },
        { user_id: 2, display_name: 'Design Agent', account_type: 'bot', is_bot: true },
      ],
      group: { id: 10, name: 'Agent task', has_bot: true, is_agent_task: true },
    });
    await mountTopic(root, 'grp_10', { isGroup: true, groupId: 10 });
    await act(async () => {
      await flushPromises();
    });
    expect(container.querySelector('textarea.v3-composer-input').placeholder)
      .toBe('输入指令，我帮您完成');

    api.getAgents.mockResolvedValueOnce({
      agents: [{ uid: 3, username: 'agent', display_name: 'Agent', is_bot: true }],
    });
    await mountTopic(root, 'p2p_1_3', { isGroup: false, groupId: null });
    await act(async () => {
      await flushPromises();
    });
    expect(container.querySelector('textarea.v3-composer-input').placeholder)
      .toBe('输入指令，我帮您完成');

    api.getFriends.mockResolvedValueOnce({
      friends: [{ id: 4, username: 'friend', display_name: 'Friend', account_type: 'human' }],
    });
    api.getAgents.mockResolvedValueOnce({ agents: [] });
    await mountTopic(root, 'p2p_1_4', { isGroup: false, groupId: null });
    await act(async () => {
      await flushPromises();
    });
    expect(container.querySelector('textarea.v3-composer-input').placeholder)
      .toBe('输入消息');
  });

  it('resolves group sender identity when message uid is a string', async () => {
    api.getMessages.mockResolvedValueOnce({
      messages: [
        { id: 72, seq_id: 72, topic_id: 'grp_9', from_uid: '2', type: 'text', content: '来自助手的消息' },
      ],
    });
    api.getGroupInfo.mockResolvedValueOnce({
      group: { id: 9, name: '字符串 UID 群聊' },
      members: [{ user_id: 1, display_name: 'Me' }, {
        user_id: 2,
        display_name: 'Design Agent',
        avatar_url: '/uploads/design-agent.png',
        is_bot: true,
      }],
    });

    await mountTopic(root, 'grp_9', { isGroup: true, groupId: 9 });
    await act(async () => {
      await flushPromises();
    });

    const message = container.querySelector('.mock-chat-message[data-message-id="72"]');
    expect(message?.dataset.senderName).toBe('Design Agent');
    expect(message?.dataset.senderAvatar).toBe('/uploads/design-agent.png');
  });

  it('opens a saved Wiki injection from the timeline and keeps the last selected batch on reopening', async () => {
    sourceJourney.enabled = true;
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const bot = { id: 2, display_name: 'Saturday', is_bot: true };
    const messages = ['previous', 'initial', 'refresh'].map((kind, index) => {
      const payload = { kind, timestamp: '2026-07-01T00:00:0' + index + 'Z', event_id: 'event-' + index };
      return { id: 74 + index, from_uid: 2, type: 'wiki_injection', content: payload, created_at: payload.timestamp };
    });
    api.getMessages.mockResolvedValueOnce({ messages: [
      { id: 73, from_uid: 1, type: 'text', content: 'Try it', created_at: '2026-06-30T23:59:59Z' },
      ...messages,
      { id: 77, from_uid: 2, type: 'text', content: 'Final reply', created_at: '2026-07-01T00:00:03Z' },
    ] });
    api.getFriends.mockResolvedValueOnce({ friends: [bot] });
    api.getWikiInjection.mockImplementation(async (botUid, eventId) => ({
      summary: 'Summary ' + eventId, references: [{ wiki_id: 'mem_one', title: 'A Wiki', evidence_level: 'wiki_body' }], votes: {},
    }));
    api.voteOnWikiInjection.mockResolvedValue({});
    await mountTopic(root, 'p2p_1_2', { topicName: bot.display_name, wikiMemoryEnabled: true });
    await act(async () => { await flushPromises(); });
    const click = element => act(async () => { element.click(); await flushPromises(); });
    const toggle = container.querySelector('.cc-wiki-injection-toggle');
    await click(toggle);
    expect(container.querySelector('.cc-wiki-injection-summary')?.textContent).toBe('Summary event-0');
    await click(container.querySelector('.cc-wiki-injection-heading h3 button'));
    await click(container.querySelector('.cc-wiki-injection-menu button:last-child'));
    expect(container.querySelector('.cc-wiki-injection-summary')?.textContent).toBe('Summary event-2');
    await click(container.querySelector('[aria-label="A Wiki有帮助"]'));
    expect(api.voteOnWikiInjection).toHaveBeenCalledWith(2, 'event-2', 'mem_one', 1);
    await click(container.querySelector('[aria-label="关闭记忆注入"]'));
    await click(toggle);
    expect(container.querySelector('.cc-wiki-injection-summary')?.textContent).toBe('Summary event-2');
    await click(container.querySelector('button[aria-label^="执行详情"]'));
    const olderToggle = container.querySelector('.v3-working-steps-toggle');
    expect(olderToggle).not.toBeNull();
    await click(olderToggle);
    await click(container.querySelectorAll('.cc-wiki-injection-step')[1]);
    expect(container.querySelector('.cc-wiki-injection-summary')?.textContent).toBe('Summary event-1');
  });

  it('places a delayed injection in the receiving turn and labels carryover in the next turn', async () => {
    sourceJourney.enabled = true;
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    api.getFriends.mockResolvedValueOnce({ friends: [{ id: 2, display_name: 'Saturday', is_bot: true }] });
    api.getMessages.mockResolvedValueOnce({ messages: [
      { id: 73, from_uid: 1, type: 'text', content: 'First question', created_at: '2026-07-01T00:00:00Z' },
      { id: 74, from_uid: 2, type: 'text', content: 'First answer', created_at: '2026-07-01T00:00:02Z' },
      { id: 75, from_uid: 1, type: 'text', content: 'Next question', created_at: '2026-07-01T00:00:03Z' },
    ] });
    await mountTopic(root, 'p2p_1_2', { topicName: 'Saturday', wikiMemoryEnabled: true });
    await act(async () => { await flushPromises(); });

    await act(async () => {
      for (const [seq, reply_to, kind, second] of [[76, 73, 'initial', '01'], [77, 75, 'previous', '04']]) {
        wsHandler({ data: {
          topic: 'p2p_1_2', from: 'usr2', seq, reply_to, type: 'wiki_injection', ts: '2026-07-01T00:00:05Z',
          content: { type: 'wiki_injection', kind, event_id: 'event-' + seq, timestamp: '2026-07-01T00:00:' + second + 'Z' },
        } });
      }
      await flushPromises();
    });

    const anchors = [...container.querySelectorAll('[data-search-message-id]')].map(node => node.dataset.searchMessageId);
    expect(anchors.filter(id => ['73', '74', '75', '76', '77'].includes(id))).toEqual(['73', '76', '74', '75', '77']);
    const detailToggles = [...container.querySelectorAll('button[aria-label^="执行详情"]')];
    expect(detailToggles).toHaveLength(2);
    await act(async () => detailToggles.forEach(button => button.click()));
    const labels = [...container.querySelectorAll('.cc-wiki-injection-step')].map(button => button.textContent);
    expect(labels).toEqual([expect.stringContaining('本轮检索'), expect.stringContaining('上轮补充')]);
  });

  // Failure modes: the timeline keeps the source-bearing group with reasoning
  // hidden, but neither the process nor the memory list opens automatically.
  it.each([true, false])('opens Diary sources from the memory list with showThinking=%s', async (showThinking) => {
    sourceJourney.enabled = true;
    localStorage.setItem('cc_show_thinking', String(showThinking));
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const { workingMessages } = await import('../dev/fixtures/diary-sources');
    const diary = workingMessages().map((message, index) => ({
      ...message, id: 73 + index, seq_id: 73 + index, from_uid: 2,
      topic_id: 'p2p_1_2', created_at: '2026-07-01T00:00:0' + index + 'Z',
    }));
    api.getMessages.mockResolvedValueOnce({ messages: [...diary, {
      id: 75, from_uid: 2, type: 'text', content: 'Final reply', created_at: '2026-07-01T00:00:03Z',
    }] });
    api.getFriends.mockResolvedValueOnce({ friends: [{ id: 2, display_name: 'Agent', is_bot: true }] });
    await mountTopic(root, 'p2p_1_2', { topicName: 'Agent' });
    await act(async () => { await flushPromises(); });
    expect(container.querySelectorAll('.cc-memory-source')).toHaveLength(0);
    expect(container.textContent).toContain('Final reply');
    expect(container.querySelector('.v3-working-toggle[aria-expanded="true"]')).toBeNull();
    const memoryToggle = container.querySelector('.cc-memory-toggle');
    expect(memoryToggle?.getAttribute('aria-expanded')).toBe('false');
    await act(async () => { memoryToggle.click(); await flushPromises(); });
    const sources = container.querySelectorAll('.cc-memory-source.is-diary');
    expect(sources).toHaveLength(2);
    const dir = process.env.DIARY_ARTIFACT_DIR || '/tmp/catsco-diary-sources';
    mkdirSync(dir, { recursive: true });
    writeFileSync(dir + '/timeline-' + showThinking + '.json', JSON.stringify({ showThinking, initialSources: 0, memoryListSources: sources.length, finalReplyVisible: true }));
  });

  it.each([true, false])('keeps saved Branch sources in the timeline with showThinking=%s', async (showThinking) => {
    sourceJourney.enabled = true;
    localStorage.setItem('cc_show_thinking', String(showThinking));
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const { default: capture } = await import('../../../server/testdata/memory-branch.v1.json');
    const messages = capture.events.map((payload, index) => ({
      id: 73 + index, from_uid: 2, type: 'text', content: '',
      content_blocks: [{ type: 'memory_branch', payload }],
      created_at: '2026-07-01T00:00:0' + index + 'Z',
    }));
    api.getMessages.mockResolvedValueOnce({ messages });
    api.getFriends.mockResolvedValueOnce({ friends: [{ id: 2, display_name: 'Agent', is_bot: true }] });
    await mountTopic(root, 'p2p_1_2', { topicName: 'Agent' });
    await act(async () => { await flushPromises(); });
    expect(container.querySelectorAll('.cc-memory-source')).toHaveLength(0);
    const sourcesToggle = container.querySelector('.cc-memory-toggle');
    await act(async () => { sourcesToggle.click(); await flushPromises(); });
    const sources = container.querySelectorAll('.cc-memory-source');
    expect(sources).toHaveLength(new Set(capture.events.at(-1).nodes.map(node => JSON.stringify(node.reader))).size);
    expect(container.textContent).toContain('回答引用');
    const dir = process.env.BRANCH_ARTIFACT_DIR || '/tmp/catsco-branch-sources';
    mkdirSync(dir, { recursive: true });
    writeFileSync(dir + '/timeline-' + showThinking + '.json', JSON.stringify({ showThinking, sources: sources.length, answerRefs: 1 }));
  });

  it('keeps sender metadata on the first visible reply when thinking is hidden', async () => {
    localStorage.setItem('cc_show_thinking', 'false');
    api.getMessages.mockResolvedValueOnce({
      messages: [
        { id: 73, seq_id: 73, topic_id: 'p2p_1_2', from_uid: 2, type: 'thinking', content: '内部过程', created_at: '2026-07-01T00:00:00Z' },
        { id: 74, seq_id: 74, topic_id: 'p2p_1_2', from_uid: 2, type: 'text', content: '最终回复', created_at: '2026-07-01T00:00:01Z' },
      ],
    });
    api.getFriends.mockResolvedValueOnce({
      friends: [{ id: 2, display_name: 'Agent', avatar_url: '/uploads/agent.png', is_bot: true }],
    });

    await mountTopic(root, 'p2p_1_2', { topicName: 'Agent', topicAvatarUrl: '/uploads/agent.png' });
    await act(async () => {
      await flushPromises();
    });

    const message = container.querySelector('.mock-chat-message[data-message-id="74"]');
    expect(message?.dataset.senderName).toBe('Agent');
    expect(message?.dataset.senderAvatar).toBe('/uploads/agent.png');
    expect(message?.dataset.consecutive).toBe('false');
  });

  it('keeps sender metadata when the first Agent narrative is folded into a tool trace', async () => {
    api.getMessages.mockResolvedValueOnce({
      messages: [
        {
          id: 741,
          topic_id: 'p2p_1_2',
          from_uid: 1,
          type: 'text',
          content: '整理近期公开的金融行业新闻资讯，生成一份市场洞察摘要。',
          created_at: '2026-08-18T09:00:00Z',
        },
        {
          id: 742,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          role: 'assistant',
          type: 'text',
          content: '收到。我会先核实公开来源，再生成市场洞察摘要。',
          created_at: '2026-08-18T09:00:01Z',
        },
        {
          id: 743,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          type: 'tool_use',
          content: 'execute_shell',
          metadata: { id: 'tool-743' },
          created_at: '2026-08-18T09:00:02Z',
        },
      ],
    });
    api.getFriends.mockResolvedValueOnce({
      friends: [{
        id: 2,
        display_name: '市场洞察助理',
        avatar_url: '/uploads/market-agent.png',
        is_bot: true,
      }],
    });

    await mountTopic(root, 'p2p_1_2', {
      topicName: '市场洞察助理',
      topicAvatarUrl: '/uploads/market-agent.png',
    });
    await act(async () => {
      await flushPromises();
    });

    const workingMessage = container.querySelector('[data-working-only="true"]');
    expect(workingMessage?.dataset.workingMessageIds).toBe('742,743');
    expect(workingMessage?.dataset.senderName).toBe('市场洞察助理');
    expect(workingMessage?.dataset.senderAvatar).toBe('/uploads/market-agent.png');
    expect(workingMessage?.dataset.consecutive).toBe('false');
  });

  it('shows Agent identity when a live working group follows a visible user message', () => {
    const userGroup = {
      type: 'text',
      message: { id: 751, from_uid: 1 },
      sourceMessages: [{ id: 751, from_uid: 1 }],
      sender: { name: 'Cycren', isBot: false },
      isConsecutive: false,
    };
    const workingGroup = {
      type: 'working',
      messages: [{ id: 752, from_uid: 2, type: 'tool_use', content: 'execute_shell' }],
      sender: { name: '市场洞察助理', isBot: true },
      isConsecutive: true,
    };
    const outputGroup = {
      type: 'text',
      message: { id: 753, from_uid: 2, role: 'assistant', type: 'text', content: '已完成。' },
      sourceMessages: [{ id: 753, from_uid: 2, role: 'assistant', type: 'text', content: '已完成。' }],
      sender: { name: '市场洞察助理', isBot: true },
      isConsecutive: true,
    };

    const reconciled = reconcileRenderedGroupConsecutiveness([
      userGroup,
      workingGroup,
      outputGroup,
    ]);

    expect(reconciled[1].isConsecutive).toBe(false);
    expect(reconciled[2].isConsecutive).toBe(true);
  });

  it('ignores a stale group profile response after switching conversations', async () => {
    const firstGroupProfile = deferred();
    const secondGroupProfile = deferred();
    api.getMessages
      .mockResolvedValueOnce({ messages: [] })
      .mockResolvedValueOnce({
        messages: [
          { id: 75, seq_id: 75, topic_id: 'grp_10', from_uid: 3, type: 'text', content: '当前群的消息' },
        ],
      });
    api.getGroupInfo
      .mockImplementationOnce(() => firstGroupProfile.promise)
      .mockImplementationOnce(() => secondGroupProfile.promise);

    await mountTopic(root, 'grp_9', { isGroup: true, groupId: 9 });
    await mountTopic(root, 'grp_10', { isGroup: true, groupId: 10 });

    await act(async () => {
      secondGroupProfile.resolve({
        group: { id: 10, name: '当前群' },
        members: [{ user_id: 1, display_name: 'Me' }, {
          user_id: 3,
          display_name: 'Current Agent',
          avatar_url: '/uploads/current-agent.png',
          is_bot: true,
        }],
      });
      await flushPromises();
    });

    await act(async () => {
      firstGroupProfile.resolve({
        group: { id: 9, name: '旧群' },
        members: [{ user_id: 1, display_name: 'Me' }, {
          user_id: 2,
          display_name: 'Stale Agent',
          avatar_url: '/uploads/stale-agent.png',
          is_bot: true,
        }],
      });
      await flushPromises();
    });

    const message = container.querySelector('.mock-chat-message[data-message-id="75"]');
    expect(message?.dataset.senderName).toBe('Current Agent');
    expect(message?.dataset.senderAvatar).toBe('/uploads/current-agent.png');
  });

  it('uses the live Agent roster when the peer profile request has no result', async () => {
    const rosterAgent = {
      uid: 2,
      username: 'roster-agent',
      display_name: 'Roster Agent',
      avatar_url: '/uploads/roster-agent.png',
      is_bot: true,
    };
    let agentRequestCount = 0;
    api.getAgents.mockImplementation(() => {
      agentRequestCount += 1;
      return Promise.resolve(agentRequestCount === 1 ? { agents: [rosterAgent] } : { agents: [] });
    });
    api.getFriends.mockResolvedValueOnce({ friends: [] });
    api.getMessages.mockResolvedValueOnce({
      messages: [{ id: 76, seq_id: 76, topic_id: 'p2p_1_2', from_uid: 2, type: 'text', content: 'Roster reply' }],
    });

    await mountTopic(root, 'p2p_1_2', { topicName: '', topicAvatarUrl: '' });
    await act(async () => {
      await flushPromises();
    });

    const message = container.querySelector('.mock-chat-message[data-message-id="76"]');
    expect(message?.dataset.senderName).toBe('Roster Agent');
    expect(message?.dataset.senderAvatar).toBe('/uploads/roster-agent.png');
  });

  it('does not restore a failed old-topic draft after the user has switched topics', async () => {
    let rejectSend;
    api.sendMessage.mockImplementationOnce(() => new Promise((resolve, reject) => {
      rejectSend = reject;
    }));

    await mountTopic(root, 'p2p_1_2');

    const textarea = container.querySelector('textarea.v3-composer-input');
    await act(async () => {
      typeDraft(textarea, 'old topic draft');
    });

    await act(async () => {
      Simulate.click(container.querySelector('button.v3-send'));
    });

    expect(container.querySelector('textarea.v3-composer-input').value).toBe('');

    await mountTopic(root, 'p2p_1_3');

    await act(async () => {
      rejectSend(new Error('send failed'));
      await Promise.resolve();
    });

    expect(container.querySelector('textarea.v3-composer-input').value).toBe('');
  });

  it('grows the composer until it reaches the scroll cap', async () => {
    await mountTopic(root, 'p2p_1_2');

    const textarea = container.querySelector('textarea.v3-composer-input');
    let scrollHeight = 128;
    Object.defineProperty(textarea, 'scrollHeight', {
      configurable: true,
      get: () => scrollHeight,
    });

    await act(async () => {
      typeDraft(textarea, 'line 1\nline 2\nline 3');
    });

    expect(textarea.style.height).toBe('128px');
    expect(textarea.style.overflowY).toBe('hidden');

    scrollHeight = 260;
    await act(async () => {
      typeDraft(textarea, 'line 1\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7\nline 8');
    });

    expect(textarea.style.height).toBe('200px');
    expect(textarea.style.overflowY).toBe('auto');
  });

  it('sends an ordinary friend message directly from an empty conversation', async () => {
    api.getFriends.mockResolvedValueOnce({
      friends: [{ id: 2, username: 'alice', display_name: 'Alice', account_type: 'human' }],
    });

    await mountTopic(root, 'p2p_1_2');

    const textarea = container.querySelector('textarea.v3-composer-input');
    await act(async () => {
      typeDraft(textarea, '普通好友消息');
    });
    await act(async () => {
      Simulate.click(container.querySelector('button.v3-send'));
      await Promise.resolve();
    });

    expect(api.sendMessage).toHaveBeenCalledWith('p2p_1_2', expect.objectContaining({ content: '普通好友消息', client_msg_id: expect.any(String) }), undefined);
  });

  it('keeps an unconfirmed send visible on its own topic and retries with the same id', async () => {
    const topic = 'p2p_1_2';
    const pending = deferred();
    const composerQueueStore = createComposerQueueStore();
    const props = { composerQueueStore };
    const input = () => container.querySelector('textarea.v3-composer-input');
    await mountTopic(root, topic, props);
    api.sendMessage.mockReturnValueOnce(pending.promise);
    await act(async () => typeDraft(input(), '彩排改到周五'));
    await act(async () => Simulate.keyDown(input(), { key: 'Enter' }));
    const original = api.sendMessage.mock.calls[0][1];
    await mountTopic(root, 'p2p_1_3', props);
    await act(async () => { pending.reject(new Error('503')); await flushPromises(); });
    expect(composerQueueStore.unsentTopics()).toEqual(new Set([topic]));
    expect(container.textContent).not.toContain('发送未确认');
    expect(input().value).toBe('');
    await mountTopic(root, topic, props);
    expect(input().value).toBe('彩排改到周五');
    expect(container.textContent).toContain('发送未确认');
    expect(container.textContent).toContain('503');
    await act(async () => Simulate.click(container.querySelector('button[aria-label="重新发送"]')));
    expect(api.sendMessage.mock.calls[1][1].client_msg_id).toBe(original.client_msg_id);
    expect(composerQueueStore.unsentTopics().size).toBe(0);
    expect(container.textContent).not.toContain('发送未确认');
  });

  it.each([true, false])('matches a late echo by client id and respects edits (%s)', async edited => {
    const topic = 'p2p_1_2';
    await mountTopic(root, topic);
    const input = container.querySelector('textarea.v3-composer-input');
    api.sendMessage.mockRejectedValueOnce(new Error('offline'));
    await act(async () => typeDraft(input, '待确认'));
    await act(async () => Simulate.keyDown(input, { key: 'Enter' }));
    expect(container.textContent).toContain('发送未确认');
    if (edited) await act(async () => typeDraft(input, '新的内容'));
    const body = api.sendMessage.mock.calls[0][1];
    await act(async () => wsHandler({ data: { topic, from: 'usr1', seq_id: 77, ...body } }));
    expect(container.textContent).not.toContain('发送未确认');
    expect(input.value).toBe(edited ? '新的内容' : '');
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('recognizes an echo before an HTTP failure and reuses the ID of an unconfirmed retry', async () => {
    const topic = 'p2p_1_2';
    await mountTopic(root, topic);
    const input = container.querySelector('textarea.v3-composer-input');
    const send = () => Simulate.keyDown(input, { key: 'Enter' });
    const first = deferred();
    api.sendMessage.mockReturnValueOnce(first.promise);
    await act(async () => typeDraft(input, '已送达'));
    await act(async () => { send(); await flushPromises(); });
    const id = api.sendMessage.mock.calls[0][1].client_msg_id;
    await act(async () => {
      wsHandler({ data: { topic, from: 'usr1', seq_id: 77, client_msg_id: id, content: '已送达' } });
      first.reject(new Error('503'));
      await flushPromises();
    });
    expect(container.querySelectorAll('[data-message-content="已送达"]')).toHaveLength(1);
    expect(input.value).toBe('');
    expect(container.textContent).not.toContain('发送失败');
    api.sendMessage.mockRejectedValueOnce(new Error('offline'));
    await act(async () => typeDraft(input, '再发一条'));
    await act(async () => { send(); await flushPromises(); });
    expect(input.value).toBe('再发一条');
    await act(async () => { send(); await flushPromises(); });
    expect(api.sendMessage.mock.calls[2][1].client_msg_id).toBe(api.sendMessage.mock.calls[1][1].client_msg_id);
    expect(api.sendMessage.mock.calls[2][1].client_msg_id).not.toBe(id);
  });

  it.each(['rejected', 'echoed'])('respects a newer draft cleared during a pending send (%s)', async outcome => {
    const topic = 'p2p_1_2';
    const pending = deferred();
    const file = { name: 'a.png', file_key: 'a.png', url: '/uploads/images/a.png', size: 42 };
    const attachment = { name: file.name, type: 'image', content: { type: 'image', payload: file } };
    const composerDraftStore = {
      inputDrafts: new Map([[topic, '待确认']]),
      attachmentDrafts: new Map([[topic, [attachment]]]),
    };
    const composerQueueStore = createComposerQueueStore(1);
    await mountTopic(root, topic, { composerDraftStore, composerQueueStore });
    const input = container.querySelector('textarea.v3-composer-input');
    api.sendMessage.mockReturnValueOnce(pending.promise);
    await act(async () => { Simulate.keyDown(input, { key: 'Enter' }); await flushPromises(); });
    const body = api.sendMessage.mock.calls[0][1];
    await act(async () => typeDraft(input, '后来写的内容'));
    await act(async () => typeDraft(input, ''));
    await act(async () => {
      if (outcome === 'echoed') {
        wsHandler({ data: { topic, from: 'usr1', seq_id: 77, ...body } });
      }
      pending.reject(new Error('503'));
      await flushPromises();
    });
    expect(input.value).toBe('');
    expect(container.querySelector('.v3-composer-attachment-chip')).toBeNull();
    if (outcome === 'echoed') {
      expect(composerQueueStore.failures()).toEqual([]);
      expect(container.querySelectorAll('[data-message-content="待确认"]')).toHaveLength(1);
    } else {
      expect(composerQueueStore.failures()).toMatchObject([{
        topic, clientId: body.client_msg_id, input: '待确认', attachments: [attachment],
      }]);
      const action = [...container.querySelectorAll('button')].find(btn => btn.textContent === '找回内容');
      await act(async () => action.click());
      expect(input.value).toBe('待确认');
      expect(container.querySelector('.v3-composer-attachment-chip')).toBeTruthy();
    }
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('keeps a failed send retrievable without replacing newer work across topics', async () => {
    const topic = 'p2p_1_2';
    const pending = deferred();
    const draftStore = createComposerDraftStore('outbox');
    const props = { composerDraftStore: draftStore, composerQueueStore: createComposerQueueStore(1) };
    await mountTopic(root, topic, props);
    const input = container.querySelector('textarea.v3-composer-input');
    api.sendMessage.mockReturnValueOnce(pending.promise);
    await act(async () => typeDraft(input, '待确认'));
    await act(async () => { Simulate.keyDown(input, { key: 'Enter' }); await flushPromises(); });
    await mountTopic(root, 'p2p_1_3', props);
    expect(input.disabled).toBe(false);
    await act(async () => typeDraft(input, '另一会话'));
    await act(async () => root.render(null));
    await mountTopic(root, topic, props);
    const restored = container.querySelector('textarea.v3-composer-input');
    await act(async () => typeDraft(restored, '后来写的内容'));
    await act(async () => { pending.reject(new Error('503')); await flushPromises(); });
    expect(restored.value).toBe('后来写的内容');
    const action = [...container.querySelectorAll('button')].find(btn => btn.textContent === '找回内容');
    await act(async () => action.click());
    expect(restored.value).toBe('待确认');
    await act(async () => [...container.querySelectorAll('button')].find(btn => btn.textContent === '取消编辑').click());
    expect(restored.value).toBe('后来写的内容');
  });

  it('keeps live deliveries across a stale empty snapshot, a topic switch and a reconnect', async () => {
    const topic = 'p2p_1_2';
    const history = deferred();
    api.getMessages.mockReturnValueOnce(history.promise);
    await mountTopic(root, topic);
    await act(async () => wsHandler({ data: { topic, from: 'usr2', seq_id: 19, content: '实时回复' } }));
    await act(async () => { history.resolve({ messages: [] }); await flushPromises(); });
    expect(container.querySelector('[data-message-content="实时回复"]')).toBeTruthy();
    await mountTopic(root, 'p2p_1_3');
    await mountTopic(root, topic);
    expect(container.querySelector('[data-message-content="实时回复"]')).toBeTruthy();
    api.getMessages.mockResolvedValueOnce({ messages: [{ id: 20, seq_id: 20, from_uid: 2, type: 'text', content: '离线回复' }] });
    await act(async () => { wsHandler({ _type: 'ws_close' }); wsHandler({ _type: 'ws_open' }); await flushPromises(); });
    expect(container.querySelector('[data-message-content="离线回复"]')).toBeTruthy();
    expect(updateTopicSeq).toHaveBeenCalledWith(topic, 20);
  });

  it('seeds replay history from initial REST and ignores the previous turn while awaiting an answer', async () => {
    const topic = 'p2p_1_2';
    api.getAgents.mockResolvedValue({ agents: [{ uid: 2, topic_id: topic, is_bot: true }] });
    api.getMessages.mockResolvedValueOnce({ messages: [{
      id: 30, seq_id: 30, from_uid: 2, type: 'text', content: '上一轮', metadata: { run_id: 'old' },
    }] });
    await mountTopic(root, topic);
    expect(updateTopicSeq).toHaveBeenCalledWith(topic, 30);
    const input = container.querySelector('textarea.v3-composer-input');
    await act(async () => typeDraft(input, '新问题'));
    await act(async () => { Simulate.keyDown(input, { key: 'Enter' }); await flushPromises(); });
    await act(async () => wsHandler({ task_status: { topic_id: topic, source_uid: 2, run_id: 'older',
      state: 'completed', updated_at: new Date(Date.now() - 15_000).toISOString() } }));
    expect(container.querySelector('.v3-composer-box').getAttribute('aria-busy')).toBe('true');
    await act(async () => wsHandler({ data: { topic, from: 'usr2', seq_id: 30, content: '上一轮' } }));
    expect(container.querySelector('.v3-composer-box').getAttribute('aria-busy')).toBe('true');
    await act(async () => wsHandler({ data: { topic, from: 'usr2', seq_id: 101, content: '本轮回复' } }));
    expect(container.querySelector('.v3-composer-box').getAttribute('aria-busy')).not.toBe('true');
  });

  it('restores the reading anchor on topic return and honors explicit jumps', async () => {
    const topic = 'p2p_1_2';
    const messages = [40, 41, 42].map(id => ({ id, seq_id: id, from_uid: 2, type: 'text', content: '消息' + id }));
    api.getMessages.mockImplementation(async request => ({ messages: request === topic ? messages : [] }));
    await mountTopic(root, topic);
    const timeline = container.querySelector('.v3-timeline');
    Object.defineProperties(timeline, {
      scrollHeight: { configurable: true, value: 1500 },
      clientHeight: { configurable: true, value: 300 },
    });
    timeline.getBoundingClientRect = () => ({ top: 0, bottom: 300 });
    let layoutShift = 0;
    const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () {
      const offset = (Number(this.dataset?.searchMessageId || 0) - 40) * 500 - timeline.scrollTop + layoutShift;
      return { top: offset, bottom: offset + 450 };
    });
    try {
      await act(async () => { timeline.scrollTop = 1200; Simulate.scroll(timeline); });
      layoutShift = 300; // The first scroll sees estimated row heights.
      await act(async () => { timeline.scrollTop = 560; Simulate.scroll(timeline); });
      await nextAnimationFrame();
      layoutShift = 0; // No second scroll event when the true heights settle.
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      layoutShift = 240; // Child layout can change before the parent cleanup.
      await mountTopic(root, 'p2p_1_3');
      layoutShift = 0;
      await mountTopic(root, topic);
      expect(timeline.scrollTop).toBe(560);
      layoutShift = 160; // Skipped rows acquire their actual heights after scrolling.
      await nextAnimationFrame();
      expect(timeline.scrollTop).toBe(720);
      await act(async () => { Simulate.wheel(timeline); timeline.scrollTop = 450; Simulate.scroll(timeline); });
      await nextAnimationFrame();
      expect(timeline.scrollTop).toBe(450);
      await mountTopic(root, 'p2p_1_3');
      await mountTopic(root, topic, { messageLocationRequest: { topicId: topic, messageId: 42, requestId: 22 } });
      expect(api.getMessages.mock.calls.at(-1).at(-1).aroundId).toBe(42);
    } finally { spy.mockRestore(); }
  });

  it('restores failures per account and topic, removing only the dismissed entry until logout', () => {
    const store = createComposerQueueStore(1);
    const attachment = { type: 'image', content: { payload: { file_key: 'cat.png', url: '/uploads/images/cat.png' } } };
    const first = { topic: 'a', clientId: 'one', fingerprint: 'first', input: '失败草稿', mentions: [], attachments: [attachment] };
    const second = { ...first, topic: 'b', clientId: 'two' };
    store.retainFailure(first);
    store.retainFailure(second);
    const other = createComposerQueueStore(2);
    expect(other.failures()).toEqual([]);
    other.retainFailure({ ...first, clientId: 'other' });
    const restored = createComposerQueueStore(1);
    expect(restored.failures()).toEqual(expect.arrayContaining([first, second]));
    restored.dismissFailure('one');
    expect(createComposerQueueStore(1).failures()).toEqual([second]);
    restored.clear();
    restored.retainFailure(first);
    expect(createComposerQueueStore(1).failures()).toEqual([]);
    expect(createComposerQueueStore(2).failures()).toEqual([{ ...first, clientId: 'other' }]);
  });

  it('restores a tab queue only for its owner and never auto-retries an interrupted send', () => {
    const topic = 'grp_91';
    const store = createComposerQueueStore(1);
    store.update(topic, () => ({ items: [{ text: '队列', id: 'id', clientId: 'id', status: 'sending' }],
      waitFor: { task: { topic_id: topic, source_uid: 2, run_id: 'run' }, nextRun: false } }));
    expect(createComposerQueueStore(2).read(topic).items).toEqual([]);
    expect(createComposerQueueStore(1).read(topic).items[0]).toMatchObject({ status: 'failed', clientId: 'id' });
    store.clear();
    expect(createComposerQueueStore(1).read(topic).items).toEqual([]);
  });

  it('preserves unsent revisions on escape and a text-only confirmation', async () => {
    const topic = 'p2p_1_2';
    writeLocalVersionBinding({ topic_id: topic, source_message_id: 23, source_attachment_index: 0 },
      { url: '/uploads/files/report.docx', name: 'report.docx' }, localStorage, user.uid);
    await mountTopic(root, topic);
    const input = container.querySelector('textarea.v3-composer-input');
    await act(async () => typeDraft(input, '请只看文字'));
    const send = () => Simulate.keyDown(input, { key: 'Enter' });
    await act(async () => { send(); await flushPromises(); });
    expect(container.querySelector('[data-office-confirm-dismiss]')).toBeTruthy();
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); await flushPromises(); });
    expect(input.value).toBe('请只看文字');
    expect(api.sendMessage).not.toHaveBeenCalled();
    await act(async () => { send(); await flushPromises(); });
    await act(async () => { container.querySelector('[data-office-confirm-cancel]').click(); await flushPromises(); });
    expect(api.sendMessage.mock.calls[0][1].content_blocks).toBeUndefined();
    expect(listPendingVersions(topic, localStorage, user.uid)).toHaveLength(1);
  });

  it('distinguishes selected files from optional revisions in the send confirmation', async () => {
    const topic = 'p2p_1_2';
    writeLocalVersionBinding({ topic_id: topic, source_message_id: 23, source_attachment_index: 0 },
      { url: '/uploads/files/report.docx', name: 'report.docx' }, localStorage, user.uid);
    const files = ['a.png', 'b.png'].map(name => ({ type: 'image', name,
      content: { type: 'image', payload: { name, file_key: name, url: '/uploads/images/' + name } } }));
    await mountTopic(root, topic, { composerDraftStore: { attachmentDrafts: new Map([[topic, files]]) } });
    await act(async () => { Simulate.click(container.querySelector('button.v3-send')); await flushPromises(); });
    const dialog = container.querySelector('[data-office-confirm]');
    expect(dialog.textContent).toContain('已选附件 · a.png');
    expect(dialog.textContent).toContain('已选附件 · b.png');
    expect(dialog.textContent).toContain('可选修订版 · report.docx');
    expect(dialog.textContent).toContain('一起发送（3 个附件）');
    expect(dialog.textContent).not.toContain('只发文字');
    await act(async () => { dialog.querySelector('[data-office-confirm-cancel]').click(); await flushPromises(); });
    expect(api.sendMessage.mock.calls[0][1].content_blocks.filter(block => block.type === 'image')).toHaveLength(2);
    expect(listPendingVersions(topic, localStorage, user.uid)).toHaveLength(1);
  });

  it('allows a text send when the final poll of an empty restored phone session fails', async () => {
    await mountTopic(root, 'p2p_1_2', { composerDraftStore: draftWithPhoneUpload() });
    api.getMobileUploadSession.mockRejectedValueOnce(new Error('503'));
    const input = container.querySelector('textarea.v3-composer-input');
    await act(async () => typeDraft(input, '纯文字'));
    await act(async () => { Simulate.keyDown(input, { key: 'Enter' }); await flushPromises(); });
    expect(api.getMobileUploadSession).toHaveBeenNthCalledWith(2, 'abc123');
    expect(api.sendMessage.mock.calls[0][1].content).toBe('纯文字');
  });

  it('restores the original text and attachment after an edit is cancelled or sent', async () => {
    const topic = 'p2p_1_2';
    const file = { name: 'a.png', file_key: 'a.png', url: '/uploads/images/a.png', size: 42 };
    const draft = { inputDrafts: new Map([[topic, '保留原文']]), attachmentDrafts: new Map([[topic,
      [{ name: 'a.png', type: 'image', content: { type: 'image', payload: file } }]]]) };
    api.getMessages.mockResolvedValueOnce({ messages: [{ id: 8, from_uid: 1, content: '历史内容', type: 'text' }] });
    await mountTopic(root, topic, { composerDraftStore: draft });
    const input = container.querySelector('textarea.v3-composer-input');
    for (const send of [false, true]) {
      await act(async () => Simulate.click(container.querySelector('.mock-edit-message[data-message-id="8"]')));
      expect(input.value).toBe('历史内容');
      expect(container.querySelector('.v3-composer-edit').textContent).toContain('原草稿已保留');
      expect(container.querySelector('.v3-composer-attachment-chip')).toBeNull();
      await act(async () => {
        if (send) Simulate.keyDown(input, { key: 'Enter' });
        else [...container.querySelectorAll('button')].find(button => button.textContent === '取消编辑').click();
        await flushPromises();
      });
      expect(input.value).toBe('保留原文');
      expect(container.querySelector('.v3-composer-edit')).toBeNull();
      if (!send) expect(document.activeElement).toBe(input);
      expect(container.querySelector('.v3-composer-attachment-chip')).toBeTruthy();
    }
    expect(api.sendMessage.mock.calls[0][1].content_blocks).toBeUndefined();
  });

  it('resends a stored group mention, selected quote and image together', async () => {
    sourceJourney.enabled = true;
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const topic = 'grp_80';
    const quote = { start: 3, end: 6, match: '方案乙' };
    const payload = { name: 'cat.png', url: '/uploads/images/cat.png', file_key: 'cat.png', size: 42 };
    api.getMessages.mockResolvedValueOnce({ messages: [
      { id: 11, from_uid: 3, type: 'text', content: '方案甲方案乙方案丙' },
      { id: 12, from_uid: 1, type: 'text', content: '@usr43 请看', reply_to: 11, metadata: { reply_excerpt: quote },
        content_blocks: [{ type: 'text', text: '@usr43 请看', payload: { mentions: ['usr43'] } }, { type: 'image', payload }] },
    ] });
    await mountTopic(root, topic, { isGroup: true, groupId: 80 });
    const message = container.querySelector('[data-search-message-id="12"]');
    await act(async () => { message.querySelector('[aria-label="重新发送"]').click(); await flushPromises(); });
    await act(async () => { message.querySelector('[aria-label="修改后重新发送（原消息保留）"]').click(); await flushPromises(); });
    await act(async () => { Simulate.keyDown(container.querySelector('textarea.v3-composer-input'), { key: 'Enter' }); await flushPromises(); });
    expect(api.sendMessage.mock.calls).toHaveLength(2);
    for (const [, body, reply, mentions] of api.sendMessage.mock.calls) {
      expect(body.content_blocks[1].payload.file_key).toBe('cat.png');
      expect(body.metadata.reply_excerpt).toEqual(quote);
      expect(reply).toBe(11);
      expect(mentions).toEqual(['usr43']);
    }
  });

  it('uses the protocol text to recover mentions from an acknowledged local echo', () => {
    const replay = replayDraft({ content: '@小猫 请看', _canonical_content: '@usr559 请看', mentions: ['usr559'] });
    expect(replay.text).toBe('@usr559 请看');
    expect(collectStructuredMentionTargets(replay.text, replay.selections)).toEqual(['usr559']);
  });

  it('edits recorded mentions by name, preserving body paragraphs and the original recipients', async () => {
    api.getGroupInfo.mockResolvedValueOnce({ group: { id: 80 }, members: [
      { user_id: 43, display_name: '小猫', is_bot: true },
      { user_id: 559, display_name: '云准助手', is_bot: true },
    ] });
    const body = '@usr43 看看\n\n第二段';
    api.getMessages.mockResolvedValueOnce({ messages: [{
      id: 68, from_uid: 1, type: 'text', content: body.replaceAll('\n', '\r\n') + '\r\n\r\n\r\n\r\n@usr559',
      metadata: { mentions: ['usr559', 'usr43'] },
    }] });
    await mountTopic(root, 'grp_80', { isGroup: true, groupId: 80 });
    await act(async () => Simulate.click(container.querySelector('.mock-edit-message[data-message-id="68"]')));
    const input = container.querySelector('textarea.v3-composer-input');
    expect(input.value).toBe('@小猫 看看\n\n第二段 @云准助手');
    expect(input.selectionStart).toBe('@小猫 看看\n\n第二段'.length);
    await act(async () => typeDraft(input, input.value.replace('第二段', '第二段的图片')));
    await act(async () => { Simulate.keyDown(input, { key: 'Enter' }); await flushPromises(); });
    expect(api.sendMessage).toHaveBeenCalledWith('grp_80', expect.objectContaining({
      content: body + '的图片 @usr559',
    }), undefined, ['usr43', 'usr559']);
  });

  it('does not notify deleted mentions or turn literal IDs in an old message into selections', async () => {
    api.getGroupInfo.mockResolvedValueOnce({ group: { id: 80 }, members: [
      { user_id: 43, display_name: '小猫', is_bot: true },
      { user_id: 559, display_name: '云准助手', is_bot: true },
    ] });
    api.getMessages.mockResolvedValueOnce({ messages: [{
      id: 68, from_uid: 1, type: 'text', content: '保留\n\n@usr43\n\n@usr559', mentions: ['usr559'],
    }] });
    await mountTopic(root, 'grp_80', { isGroup: true, groupId: 80 });
    await act(async () => Simulate.click(container.querySelector('.mock-edit-message[data-message-id="68"]')));
    const input = container.querySelector('textarea.v3-composer-input');
    expect(input.value).toBe('保留\n\n@usr43 @云准助手');
    await act(async () => typeDraft(input, '保留\n\n@usr43'));
    expect(container.querySelector('.oc-mention-item')).toBeNull();
    await act(async () => { Simulate.keyDown(input, { key: 'Enter' }); await flushPromises(); });
    expect(api.sendMessage).toHaveBeenCalledWith('grp_80', expect.objectContaining({ content: '保留\n\n@usr43' }), undefined);
  });

  it('places a previous user instruction back into the composer for editing', async () => {
    api.getMessages.mockResolvedValueOnce({
      messages: [{
        id: 68,
        seq_id: 68,
        topic_id: 'p2p_1_2',
        from_uid: 1,
        type: 'text',
        content: 'Please review this instruction again.',
        created_at: '2026-06-09T00:00:00Z',
      }],
    });

    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises();
    });

    const editButton = container.querySelector('.mock-edit-message[data-message-id="68"]');
    expect(editButton).not.toBeNull();
    await act(async () => {
      Simulate.click(editButton);
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    });

    const textarea = container.querySelector('textarea.v3-composer-input');
    expect(textarea.value).toBe('Please review this instruction again.');
    expect(document.activeElement).toBe(textarea);
    expect(container.querySelector('.v3-composer-edit [role="status"]').textContent).toBe('正在编辑消息');
    expect(container.querySelector('.v3-attachment-notice')).toBeNull();

    await act(async () => {
      typeDraft(textarea, '');
    });

    expect(textarea.value).toBe('');
    expect(container.querySelector('.v3-attachment-notice')).toBeNull();
  });

  it('restores text and attachments when preparing a previous message to resend', async () => {
    api.getMessages.mockResolvedValueOnce({
      messages: [{
        id: 69,
        seq_id: 69,
        topic_id: 'p2p_1_2',
        from_uid: 1,
        type: 'text',
        content: '描述这张图',
        content_blocks: [
          { type: 'text', text: '描述这张图' },
          { type: 'image', payload: { file_key: 'cat.png', url: '/uploads/images/cat.png', name: 'cat.png', size: 12, mime_type: 'image/png' } },
        ],
        created_at: '2026-06-09T00:00:00Z',
      }],
    });

    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises();
      Simulate.click(container.querySelector('.mock-edit-message[data-message-id="69"]'));
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    });

    expect(container.querySelector('textarea.v3-composer-input').value).toBe('描述这张图');
    expect(container.querySelectorAll('.v3-composer-attachment-chip')).toHaveLength(1);
    expect(container.querySelector('[aria-label="预览图片：cat.png"]')).not.toBeNull();
    expect(container.querySelectorAll('.v3-composer-edit')).toHaveLength(1);
    expect(container.querySelector('.v3-attachment-notice')).toBeNull();
  });

  it('restores attachments from serialized content blocks', async () => {
    api.getMessages.mockResolvedValueOnce({
      messages: [{
        id: 691,
        seq_id: 691,
        topic_id: 'p2p_1_2',
        from_uid: 1,
        type: 'text',
        content: '描述这张 Safari 图片',
        content_blocks: JSON.stringify([
          { type: 'text', text: '描述这张 Safari 图片' },
          { type: 'image', payload: { file_key: 'safari.png', url: '/uploads/images/safari.png', name: 'safari.png', size: 16, mime_type: 'image/png' } },
        ]),
        created_at: '2026-06-09T00:00:00Z',
      }],
    });

    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises();
      Simulate.click(container.querySelector('.mock-edit-message[data-message-id="691"]'));
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    });

    expect(container.querySelector('textarea.v3-composer-input').value).toBe('描述这张 Safari 图片');
    expect(container.querySelector('[aria-label="预览图片：safari.png"]')).not.toBeNull();
    expect(container.querySelector('.v3-attachment-notice')).toBeNull();
  });

  it('keeps legacy message content when attachment blocks have no text block', async () => {
    api.getMessages.mockResolvedValueOnce({
      messages: [{
        id: 70,
        seq_id: 70,
        topic_id: 'p2p_1_2',
        from_uid: 1,
        type: 'text',
        content: '旧格式正文仍要保留',
        content_blocks: [
          { type: 'image', payload: { file_key: 'legacy.png', url: '/uploads/images/legacy.png', name: 'legacy.png', size: 12 } },
        ],
        created_at: '2026-06-09T00:00:00Z',
      }],
    });

    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises();
      Simulate.click(container.querySelector('.mock-edit-message[data-message-id="70"]'));
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    });

    expect(container.querySelector('textarea.v3-composer-input').value).toBe('旧格式正文仍要保留');
    expect(container.querySelector('[aria-label="预览图片：legacy.png"]')).not.toBeNull();
  });

  it('clears a Safari attachment drag on window blur before another drop', async () => {
    await mountTopic(root, 'p2p_1_2');
    const values = new Map();
    const dataTransfer = {
      types: [],
      setData(type, value) {
        values.set(type, value);
        if (!this.types.includes(type)) this.types.push(type);
      },
      getData: () => '',
      dropEffect: 'none',
      effectAllowed: 'none',
    };
    writeChatAttachmentDrag(dataTransfer, {
      type: 'image',
      payload: { file_key: 'stale.png', url: '/uploads/images/stale.png', name: 'stale.png' },
    });
    dataTransfer.types = [CHAT_ATTACHMENT_DRAG_FALLBACK_TYPE];

    await act(async () => {
      window.dispatchEvent(new Event('blur'));
      Simulate.drop(container.querySelector('.v3-timeline'), { dataTransfer });
      await Promise.resolve();
    });

    expect(api.uploadFile).not.toHaveBeenCalled();
    expect(container.querySelectorAll('.v3-composer-attachment-chip')).toHaveLength(0);
  });

  it('accepts a chat image drag without uploading the file again', async () => {
    await mountTopic(root, 'p2p_1_2');
    const attachment = {
      type: 'image',
      name: 'cat.png',
      size: 12,
      content: {
        type: 'image',
        payload: { file_key: 'cat.png', url: '/uploads/images/cat.png', name: 'cat.png', size: 12, mime_type: 'image/png' },
      },
    };
    const values = new Map();
    const dataTransfer = {
      types: [],
      setData: (type, value) => {
        values.set(type, value);
        if (!dataTransfer.types.includes(type)) dataTransfer.types.push(type);
      },
      getData: (type) => values.get(type) || '',
      dropEffect: 'none',
      effectAllowed: 'none',
    };
    writeChatAttachmentDrag(dataTransfer, { type: attachment.type, payload: attachment.content.payload });
    const timeline = container.querySelector('.v3-timeline');

    await act(async () => {
      Simulate.dragEnter(timeline, { dataTransfer });
      Simulate.drop(timeline, { dataTransfer });
      await Promise.resolve();
    });

    expect(api.uploadFile).not.toHaveBeenCalled();
    expect(container.querySelectorAll('.v3-composer-attachment-chip')).toHaveLength(1);
    expect(container.querySelector('[aria-label="预览图片：cat.png"]')).not.toBeNull();
    expect(container.textContent).toContain('已添加图片：cat.png');
    expect(container.querySelector('.v3-attachment-notice')).toBeNull();
    expect(container.querySelector('.v3-composer-notices .oc-visually-hidden[role="status"]').textContent)
      .toContain('已添加图片：cat.png');

    writeChatAttachmentDrag(dataTransfer, { type: attachment.type, payload: attachment.content.payload });
    await act(async () => {
      Simulate.drop(timeline, { dataTransfer });
      await Promise.resolve();
    });

    expect(container.querySelectorAll('.v3-composer-attachment-chip')).toHaveLength(1);
    expect(container.textContent).toContain('cat.png 已在待发送附件中');
    expect(container.querySelector('.v3-attachment-notice').textContent).toContain('cat.png 已在待发送附件中');
  });

  it('accepts a chat file drag without uploading the file again', async () => {
    await mountTopic(root, 'p2p_1_2');
    const values = new Map();
    const dataTransfer = {
      types: [],
      setData: (type, value) => {
        values.set(type, value);
        if (!dataTransfer.types.includes(type)) dataTransfer.types.push(type);
      },
      getData: (type) => values.get(type) || '',
      dropEffect: 'none',
      effectAllowed: 'none',
    };
    writeChatAttachmentDrag(dataTransfer, {
      type: 'file',
      payload: {
        file_key: 'report.pdf',
        url: '/uploads/files/report.pdf',
        name: 'report.pdf',
        size: 24,
        mime_type: 'application/pdf',
      },
    });

    await act(async () => {
      Simulate.drop(container.querySelector('.v3-timeline'), { dataTransfer });
      await Promise.resolve();
    });

    expect(api.uploadFile).not.toHaveBeenCalled();
    expect(container.querySelectorAll('.v3-composer-attachment-chip')).toHaveLength(1);
    expect(container.querySelector('.v3-composer-attachment-chip.is-file[title="report.pdf"]')).not.toBeNull();
    expect(container.textContent).toContain('已添加文件：report.pdf');
  });

  it('rejects a forged chat attachment token without adding a draft', async () => {
    await mountTopic(root, 'p2p_1_2');
    const dataTransfer = {
      types: [CHAT_ATTACHMENT_DRAG_TYPE],
      getData: () => '00000000-0000-4000-8000-000000000000',
      files: [],
      items: [],
      dropEffect: 'none',
    };

    await act(async () => {
      Simulate.drop(container.querySelector('.v3-timeline'), { dataTransfer });
      await Promise.resolve();
    });

    expect(api.uploadFile).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain('个附件待发送');
    expect(container.textContent).toContain('这次拖入没有识别到可上传的文件');
  });

  it('lets the composer excerpt locate its source and clears the quote explicitly', async () => {
    const longReply = '这是一段明显超过旧版六十字硬截断限制的回复内容，用来确保预览栏保留完整原文，并交给界面根据实际可用宽度显示省略号，而不是提前丢失后半段文字。';
    api.getMessages.mockResolvedValueOnce({
      messages: [{
        id: 69,
        seq_id: 69,
        topic_id: 'p2p_1_2',
        from_uid: 1,
        type: 'text',
        content: longReply,
        created_at: '2026-06-09T00:01:00Z',
      }],
    });

    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises();
    });

    const replyButton = container.querySelector('.mock-reply-message[data-message-id="69"]');
    expect(replyButton).not.toBeNull();
    await act(async () => {
      Simulate.click(replyButton);
    });

    const replyBar = container.querySelector('.oc-reply-bar');
    const closeButton = replyBar?.querySelector('.oc-reply-bar-close');
    const composerBox = container.querySelector('.v3-composer-box');
    expect(replyBar?.querySelector('.oc-reply-bar-text')?.textContent).toBe(longReply);
    expect(composerBox?.contains(replyBar)).toBe(true);
    expect(replyBar?.closest('.v3-composer-context')).not.toBeNull();
    expect(closeButton?.getAttribute('type')).toBe('button');
    expect(closeButton?.getAttribute('aria-label')).toBe('取消回复');

    await act(async () => {
      Simulate.click(replyBar.querySelector('.oc-reply-bar-content'));
    });
    const source = container.querySelector('[data-search-message-id="69"]');
    expect(source.scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ block: 'center' }));
    expect(source.classList.contains('cc-message-search-hit')).toBe(false);
    expect(composerBox.contains(replyBar)).toBe(true);

    await act(async () => {
      Simulate.click(closeButton);
    });
    expect(container.querySelector('.oc-reply-bar')).toBeNull();
  });

  it('restores a failed quoted send and protects a newer draft on a delayed retry failure', async () => {
    const topic = 'p2p_1_2';
    const messages = [12, 13].map(id => ({ id, seq_id: id, from_uid: 2, topic_id: topic, type: 'text',
      content: '消息' + id, created_at: '2026-06-09T00:01:00Z' }));
    api.getMessages.mockResolvedValue({ messages });
    await mountTopic(root, topic);
    const input = container.querySelector('textarea.v3-composer-input');
    const quote = id => Simulate.click(container.querySelector(`.mock-reply-message[data-message-id="${id}"]`));
    const send = () => Simulate.keyDown(input, { key: 'Enter', shiftKey: false });
    await act(async () => { quote(12); typeDraft(input, '第一份草稿'); });
    api.sendMessage.mockRejectedValueOnce(new Error('offline'));
    await act(async () => { send(); await flushPromises(); });
    expect(input.value).toBe('第一份草稿');
    expect(container.querySelector('.oc-reply-bar-text').textContent).toBe('消息12');
    expect(api.sendMessage).toHaveBeenCalledWith(topic, expect.objectContaining({ content: '第一份草稿', client_msg_id: expect.any(String) }), 12);

    let rejectSend;
    api.sendMessage.mockImplementationOnce(() => new Promise((_, reject) => { rejectSend = reject; }));
    await act(async () => { send(); await flushPromises(); });
    await act(async () => { quote(13); typeDraft(input, '第二份草稿'); });
    await act(async () => { rejectSend(new Error('offline')); await flushPromises(); });
    expect(input.value).toBe('第二份草稿');
    expect(container.querySelector('.oc-reply-bar-text').textContent).toBe('消息13');
    await mountTopic(root, 'p2p_1_3');
    expect(container.querySelector('.oc-reply-bar')).toBeNull();
    await mountTopic(root, topic);
    expect(container.querySelector('.oc-reply-bar-text').textContent).toBe('消息13');
    await act(async () => { send(); await flushPromises(); });
    expect(api.sendMessage).toHaveBeenCalledWith(topic, expect.objectContaining({ content: '第二份草稿', client_msg_id: expect.any(String) }), 13);
    expect(container.querySelector('.oc-reply-bar')).toBeNull();
  });

  it('lets the reply preview inherit the composer width at every viewport', () => {
    expect(openchatThemeCss).toContain('width: 100% !important;');
    expect(openchatThemeCss).not.toContain('width: min(760px, calc(100% - 40px)) !important;');
    expect(openchatThemeCss).toMatch(
      /\.oc-reply-bar-content \{[^}]*min-width: 0;[^}]*overflow: hidden;/s,
    );
  });

  it('keeps historical file metadata within two complete rows on narrow screens', () => {
    expect(openchatThemeCss).toMatch(
      /\.cloud-artifact-copy p \{[^}]*column-gap: 10px;[^}]*row-gap: 2px;[^}]*max-height: 34px;[^}]*line-height: 16px;/s,
    );
    expect(openchatThemeCss).toMatch(
      /@media \(max-width: 480px\) \{[\s\S]*?\.cloud-file-item \.cloud-artifact-copy p \{[^}]*grid-template-columns: minmax\(0, 1fr\) auto;[^}]*grid-template-rows: repeat\(2, 16px\);/,
    );
    expect(openchatThemeCss).toMatch(
      /@media \(max-width: 340px\) \{[\s\S]*?\.cloud-file-meta-time \{\s*display: none;/,
    );
  });

  it('merges adjacent assistant text chunks into one visual reply', async () => {
    mockAgentPeer();
    api.getMessages.mockResolvedValueOnce({
      messages: [
        {
          id: 70,
          seq_id: 70,
          topic_id: 'p2p_1_2',
          from_uid: 1,
          type: 'text',
          content: 'Explain providers.',
          created_at: '2026-07-20T09:23:00Z',
        },
        {
          id: 71,
          seq_id: 71,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          role: 'assistant',
          type: 'text',
          content: 'A provider supplies the service.',
          created_at: '2026-07-20T09:24:00Z',
        },
        {
          id: 72,
          seq_id: 72,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          role: 'assistant',
          type: 'text',
          content: 'The agent coordinates the work.',
          created_at: '2026-07-20T09:24:12Z',
        },
        {
          id: 73,
          seq_id: 73,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          role: 'assistant',
          type: 'text',
          content: 'The provider performs it.',
          created_at: '2026-07-20T09:24:24Z',
        },
      ],
    });

    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises();
    });

    const renderedMessages = container.querySelectorAll('.mock-chat-message');
    expect(renderedMessages).toHaveLength(2);
    const assistantReply = container.querySelector('.mock-chat-message[data-message-id="73"]');
    expect(assistantReply).not.toBeNull();
    expect(assistantReply.getAttribute('data-message-content')).toBe(
      'A provider supplies the service. The agent coordinates the work. The provider performs it.',
    );
    expect(container.querySelectorAll('.mock-regenerate-message')).toHaveLength(1);
  });

  it('preserves explicit paragraph and Markdown boundaries while merging one assistant turn', async () => {
    mockAgentPeer();
    api.getMessages.mockResolvedValueOnce({
      messages: [
        {
          id: 74,
          topic_id: 'p2p_1_2',
          from_uid: 1,
          type: 'text',
          content: '整理结果。',
          created_at: '2026-07-20T09:25:00Z',
        },
        {
          id: 75,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          role: 'assistant',
          type: 'text',
          content: '第一段。\n\n第二段。',
          created_at: '2026-07-20T09:25:10Z',
        },
        {
          id: 76,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          role: 'assistant',
          type: 'text',
          content: '- 保留列表一\n- 保留列表二',
          created_at: '2026-07-20T09:25:20Z',
        },
        {
          id: 77,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          role: 'assistant',
          type: 'text',
          content: '列表后的说明。',
          created_at: '2026-07-20T09:25:30Z',
        },
      ],
    });

    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises();
    });

    const assistantReply = container.querySelector('.mock-chat-message[data-message-id="77"]');
    expect(assistantReply?.getAttribute('data-message-content')).toBe(
      '第一段。\n\n第二段。\n\n- 保留列表一\n- 保留列表二\n\n列表后的说明。',
    );
  });

  it('keeps plan updates from the same Agent turn in one working group across assistant text', async () => {
    mockAgentPeer();
    api.getMessages.mockResolvedValueOnce({
      messages: [
        {
          id: 90,
          seq_id: 90,
          topic_id: 'p2p_1_2',
          from_uid: 1,
          type: 'text',
          content: '实现并测试这项功能',
          created_at: '2026-07-20T10:00:00Z',
        },
        {
          id: 91,
          seq_id: 91,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          type: 'tool_use',
          content: 'update_plan',
          metadata: {
            id: 'plan-1',
            turn_id: 'retry-1',
            input: {
              steps: [
                { status: 'in_progress', step: '实现功能' },
                { status: 'pending', step: '运行测试' },
              ],
            },
          },
          created_at: '2026-07-20T10:00:01Z',
        },
        {
          id: 92,
          seq_id: 92,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          type: 'tool_result',
          content: '计划已更新：0/2 已完成',
          metadata: { tool_use_id: 'plan-1', turn_id: 'retry-1' },
          created_at: '2026-07-20T10:00:02Z',
        },
        {
          id: 93,
          seq_id: 93,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          role: 'assistant',
          type: 'text',
          content: '功能和测试已经完成。',
          created_at: '2026-07-20T10:00:03Z',
        },
        {
          id: 94,
          seq_id: 94,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          type: 'tool_use',
          content: 'update_plan',
          metadata: {
            id: 'plan-2',
            turn_id: 'retry-2',
            input: {
              steps: [
                { status: 'completed', step: '实现功能' },
                { status: 'completed', step: '运行测试' },
              ],
            },
          },
          created_at: '2026-07-20T10:00:04Z',
        },
        {
          id: 95,
          seq_id: 95,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          type: 'tool_result',
          content: '计划已更新：2/2 已完成',
          metadata: { tool_use_id: 'plan-2', turn_id: 'retry-2' },
          created_at: '2026-07-20T10:00:05Z',
        },
      ],
    });

    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises();
    });

    const workingGroups = container.querySelectorAll('.oc-working-group');
    expect(workingGroups).toHaveLength(1);
    const workingMessage = workingGroups[0].querySelector('[data-working-only="true"]');
    expect(workingMessage?.dataset.workingCount).toBe('4');
    expect(workingMessage?.dataset.workingMessageIds).toBe('91,92,94,95');
    expect(container.querySelector('.mock-chat-message[data-message-id="93"]')).not.toBeNull();
  });

  it('orders one Agent turn as working trace, delivery files, then the final result', async () => {
    mockAgentPeer();
    api.getMessages.mockResolvedValueOnce({
      messages: [
        {
          id: 100,
          topic_id: 'p2p_1_2',
          from_uid: 1,
          type: 'text',
          content: '完成并打包游戏',
          created_at: '2026-07-20T11:00:00Z',
        },
        {
          id: 101,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          type: 'tool_use',
          content: 'update_plan',
          metadata: {
            id: 'plan-1',
            input: {
              steps: [
                { status: 'in_progress', step: '实现游戏' },
                { status: 'pending', step: '打包交付' },
              ],
            },
          },
          created_at: '2026-07-20T11:00:01Z',
        },
        {
          id: 102,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          type: 'tool_result',
          content: '计划已更新：0/2 已完成',
          metadata: { tool_use_id: 'plan-1' },
          created_at: '2026-07-20T11:00:02Z',
        },
        {
          id: 103,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          role: 'assistant',
          type: 'text',
          content: 'AI文本:检查和压缩包验收都通过。',
          created_at: '2026-07-20T11:00:03Z',
        },
        {
          id: 104,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          role: 'assistant',
          type: 'text',
          content: JSON.stringify({
            type: 'file',
            payload: {
              name: 'game.zip',
              url: '/uploads/files/game.zip',
              size: 4096,
              mime_type: 'application/zip',
            },
          }),
          created_at: '2026-07-20T11:00:04Z',
        },
        {
          id: 105,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          role: 'assistant',
          type: 'text',
          content: '更新版现在发送，旧存档仍可继续使用。',
          created_at: '2026-07-20T11:00:05Z',
        },
        {
          id: 106,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          type: 'tool_use',
          content: 'update_plan',
          metadata: {
            id: 'plan-2',
            input: {
              steps: [
                { status: 'completed', step: '实现游戏' },
                { status: 'completed', step: '打包交付' },
              ],
            },
          },
          created_at: '2026-07-20T11:00:06Z',
        },
        {
          id: 107,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          type: 'tool_result',
          content: '计划已更新：2/2 已完成',
          metadata: { tool_use_id: 'plan-2' },
          created_at: '2026-07-20T11:00:07Z',
        },
      ],
    });

    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises();
    });

    const orderedIDs = Array.from(container.querySelectorAll('.mock-chat-message'))
      .map((message) => message.dataset.messageId);
    expect(orderedIDs).toEqual(['100', '101', '105']);
    const workingGroups = container.querySelectorAll('.oc-working-group');
    expect(workingGroups).toHaveLength(1);
    const workingMessage = workingGroups[0].querySelector('[data-working-only="true"]');
    expect(workingMessage?.dataset.workingMessageIds).toBe('101,102,103,106,107');
    expect(workingMessage?.dataset.workingComplete).toBe('true');
    const mergedOutput = container.querySelector('[data-message-id="105"]');
    expect(mergedOutput?.dataset.artifactsFirst).toBe('true');
    expect(mergedOutput?.dataset.consecutive).toBe('true');
    expect(mergedOutput?.dataset.contentBlockCount).toBe('2');
    expect(mergedOutput?.dataset.textBlockRoles).toBe('result');
    expect(mergedOutput?.dataset.textBlockTexts).toBe('更新版现在发送，旧存档仍可继续使用。');
    expect(mergedOutput?.dataset.messageContent).toBe(
      '更新版现在发送，旧存档仍可继续使用。',
    );

  });

  it('marks a tool trace complete when the same turn has a final reply without a plan', async () => {
    mockAgentPeer();
    api.getMessages.mockResolvedValueOnce({
      messages: [
        {
          id: 120,
          topic_id: 'p2p_1_2',
          from_uid: 1,
          type: 'text',
          content: 'Run the check',
          created_at: '2026-07-20T11:30:00Z',
        },
        {
          id: 121,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          type: 'tool_use',
          content: 'execute_shell',
          metadata: { id: 'shell-1', turn_id: 'turn-no-plan' },
          created_at: '2026-07-20T11:30:01Z',
        },
        {
          id: 122,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          type: 'tool_result',
          content: 'All checks passed',
          metadata: { tool_use_id: 'shell-1', turn_id: 'turn-no-plan' },
          created_at: '2026-07-20T11:30:02Z',
        },
        {
          id: 123,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          role: 'assistant',
          type: 'text',
          content: 'The check passed.',
          metadata: { turn_id: 'turn-no-plan' },
          created_at: '2026-07-20T11:30:03Z',
        },
      ],
    });

    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises();
    });

    const workingMessage = container.querySelector('[data-working-only="true"]');
    expect(workingMessage?.dataset.workingMessageIds).toBe('121,122');
    expect(workingMessage?.dataset.workingComplete).toBe('true');
    expect(container.querySelector('[data-message-id="123"]')?.dataset.messageContent)
      .toBe('The check passed.');
  });

  it('keeps a group Agent turn unified while group member details are unavailable', async () => {
    api.getAgents.mockResolvedValueOnce({
      agents: [{
        uid: 535,
        username: 'iteration-agent',
        display_name: '自迭代测试',
        avatar_url: '/avatars/iteration-agent.png',
        is_bot: true,
      }],
    });
    api.getGroupInfo.mockRejectedValueOnce(new Error('group details unavailable'));
    api.getMessages.mockResolvedValueOnce({
      messages: [
        {
          id: 130,
          topic_id: 'grp_53',
          from_uid: 1,
          type: 'text',
          content: '制作最近选美赛事图文简报',
          created_at: '2026-07-20T12:00:00Z',
        },
        {
          id: 131,
          topic_id: 'grp_53',
          from_uid: 535,
          type: 'tool_use',
          content: 'execute_shell',
          metadata: { id: 'tool-131' },
          created_at: '2026-07-20T12:00:01Z',
        },
        {
          id: 132,
          topic_id: 'grp_53',
          from_uid: 535,
          type: 'tool_result',
          content: 'search complete',
          metadata: { tool_use_id: 'tool-131' },
          created_at: '2026-07-20T12:00:02Z',
        },
        {
          id: 133,
          topic_id: 'grp_53',
          from_uid: 535,
          type: 'text',
          content: '已确认当前最近日期的赛事。',
          created_at: '2026-07-20T12:00:03Z',
        },
        {
          id: 134,
          topic_id: 'grp_53',
          from_uid: 535,
          type: 'tool_use',
          content: 'read_file',
          metadata: { id: 'tool-134' },
          created_at: '2026-07-20T12:00:04Z',
        },
        {
          id: 135,
          topic_id: 'grp_53',
          from_uid: 535,
          type: 'tool_result',
          content: 'file ready',
          metadata: { tool_use_id: 'tool-134' },
          created_at: '2026-07-20T12:00:05Z',
        },
        {
          id: 136,
          topic_id: 'grp_53',
          from_uid: 535,
          type: 'text',
          content: {
            type: 'file',
            payload: {
              name: '最近的选美大赛图文简报.pdf',
              url: '/uploads/files/pageant.pdf',
              size: 6_300_000,
              mime_type: 'application/pdf',
            },
          },
          created_at: '2026-07-20T12:00:06Z',
        },
        {
          id: 137,
          topic_id: 'grp_53',
          from_uid: 535,
          type: 'text',
          content: '图文简报已发。',
          created_at: '2026-07-20T12:00:07Z',
        },
      ],
    });

    await mountTopic(root, 'grp_53', { isGroup: true, groupId: 53 });
    await act(async () => {
      await flushPromises();
    });

    const renderedMessages = Array.from(container.querySelectorAll('.mock-chat-message'));
    expect(renderedMessages.map((message) => message.dataset.messageId))
      .toEqual(['130', '131', '137']);
    const workingMessage = container.querySelector('[data-working-only="true"]');
    expect(workingMessage?.dataset.workingMessageIds).toBe('131,132,133,134,135');
    expect(workingMessage?.dataset.senderName).toBe('自迭代测试');
    expect(workingMessage?.dataset.senderIsBot).toBe('true');
    const mergedOutput = container.querySelector('[data-message-id="137"]');
    expect(mergedOutput?.dataset.artifactsFirst).toBe('true');
    expect(mergedOutput?.dataset.textBlockRoles).toBe('result');
    expect(mergedOutput?.dataset.messageContent).toBe('图文简报已发。');
    expect(mergedOutput?.dataset.sourceMessageIds).toBe('136,137');
    expect(mergedOutput?.dataset.senderName).toBe('自迭代测试');
  });

  it('moves compute turn attachments into the working task panel instead of the reply bubble', async () => {
    mockAgentPeer();
    api.getMessages.mockResolvedValueOnce({
      messages: [
        {
          id: 140,
          topic_id: 'p2p_1_2',
          from_uid: 1,
          type: 'text',
          content: '把成片和报告发回会话',
          created_at: '2026-07-20T12:10:00Z',
        },
        {
          id: 141,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          type: 'tool_use',
          content: 'catsco_compute',
          metadata: {
            id: 'ecs-141',
            input: { mode: 'ecs', action: 'preview' },
          },
          created_at: '2026-07-20T12:10:01Z',
        },
        {
          id: 142,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          type: 'tool_result',
          content: '工具引导\n{"mode":"ecs","state":"quoted","machines":[{"spec":{"provider":"aliyun","duration_seconds":60}}]}',
          metadata: { tool_use_id: 'ecs-141' },
          created_at: '2026-07-20T12:10:02Z',
        },
        {
          id: 143,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          type: 'tool_use',
          content: 'catsco_compute',
          metadata: {
            id: 'ecs-143',
            input: {
              mode: 'ecs',
              action: 'get_artifact',
              quote_id: 'ecs_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
              job_id: 'job-ecs',
              artifact_id: 'artifact-1',
              deliver_to_chat: true,
            },
          },
          created_at: '2026-07-20T12:10:03Z',
        },
        {
          id: 144,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          type: 'tool_result',
          content: JSON.stringify({ delivered: true, name: 'render.mp4', size: 2048, sha256: 'a'.repeat(64) }),
          metadata: { tool_use_id: 'ecs-143' },
          created_at: '2026-07-20T12:10:04Z',
        },
        {
          id: 145,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          role: 'assistant',
          type: 'text',
          reply_to: 140,
          content: {
            type: 'file',
            payload: {
              name: 'render.mp4',
              url: '/uploads/files/render.mp4',
              size: 2048,
              sha256: 'a'.repeat(64),
              mime_type: 'video/mp4',
            },
          },
          created_at: '2026-07-20T12:10:05Z',
        },
        {
          id: 146,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          role: 'assistant',
          type: 'text',
          reply_to: 140,
          content: {
            type: 'file',
            payload: {
              name: 'agent-notes.png',
              url: '/uploads/images/agent-notes.png',
              size: 512,
              mime_type: 'image/png',
            },
          },
          created_at: '2026-07-20T12:10:06Z',
        },
        {
          id: 147,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          role: 'assistant',
          type: 'text',
          reply_to: 140,
          content: '成片和报告已发回。',
          metadata: { catsco_turn_done: 'turn-ecs' },
          created_at: '2026-07-20T12:10:07Z',
        },
      ],
    });

    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises();
    });

    const working = container.querySelector('[data-working-only="true"]');
    expect(working?.dataset.computeDeliverableCount).toBe('1');
    expect(working?.dataset.computeDeliverableNames).toBe('render.mp4');
    const output = container.querySelector('[data-message-id="147"]');
    expect(output?.dataset.artifactsFirst).toBe('true');
    expect(output?.dataset.suppressDeliveryArtifacts).toBe('true');
    expect(output?.dataset.textBlockTexts).toBe('成片和报告已发回。');
  });

  it('does not attribute a same-name same-size attachment whose sha256 differs from the compute receipt', async () => {
    mockAgentPeer();
    api.getMessages.mockResolvedValueOnce({
      messages: [
        {
          id: 160,
          topic_id: 'p2p_1_2',
          from_uid: 1,
          type: 'text',
          content: '把成片发回会话',
          created_at: '2026-07-20T12:30:00Z',
        },
        {
          id: 161,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          type: 'tool_use',
          content: 'catsco_compute',
          metadata: {
            id: 'ecs-161',
            input: {
              mode: 'ecs',
              action: 'get_artifact',
              quote_id: 'ecs_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
              job_id: 'job-ecs',
              artifact_id: 'artifact-1',
              deliver_to_chat: true,
            },
          },
          created_at: '2026-07-20T12:30:01Z',
        },
        {
          id: 162,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          type: 'tool_result',
          content: JSON.stringify({ delivered: true, name: 'render.mp4', size: 2048, sha256: 'a'.repeat(64) }),
          metadata: { tool_use_id: 'ecs-161' },
          created_at: '2026-07-20T12:30:02Z',
        },
        {
          id: 163,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          role: 'assistant',
          type: 'text',
          reply_to: 160,
          content: {
            type: 'file',
            payload: {
              name: 'render.mp4',
              url: '/uploads/files/other-render.mp4',
              size: 2048,
              sha256: 'b'.repeat(64),
              mime_type: 'video/mp4',
            },
          },
          created_at: '2026-07-20T12:30:03Z',
        },
        {
          id: 164,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          role: 'assistant',
          type: 'text',
          reply_to: 160,
          content: '另一个视频已发送。',
          metadata: { catsco_turn_done: 'turn-ecs-mismatch' },
          created_at: '2026-07-20T12:30:04Z',
        },
      ],
    });

    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises();
    });

    const working = container.querySelector('[data-working-only="true"]');
    expect(working?.dataset.computeDeliverableCount).toBe('0');
    const output = container.querySelector('[data-message-id="164"]');
    expect(output?.dataset.artifactsFirst).toBe('true');
    expect(output?.dataset.suppressDeliveryArtifacts).toBe('false');
    expect(output?.dataset.textBlockTexts).toBe('另一个视频已发送。');
  });

  it('keeps agent attachments in chat when no compute artifact delivery receipt exists', async () => {
    mockAgentPeer();
    api.getMessages.mockResolvedValueOnce({
      messages: [
        {
          id: 150,
          topic_id: 'p2p_1_2',
          from_uid: 1,
          type: 'text',
          content: '帮我看看方案',
          created_at: '2026-07-20T12:20:00Z',
        },
        {
          id: 151,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          type: 'tool_use',
          content: 'catsco_compute',
          metadata: {
            id: 'ecs-151',
            input: { mode: 'ecs', action: 'preview' },
          },
          created_at: '2026-07-20T12:20:01Z',
        },
        {
          id: 152,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          type: 'tool_result',
          content: '工具引导\n{"mode":"ecs","state":"quoted","machines":[{"spec":{"provider":"aliyun","duration_seconds":60}}]}',
          metadata: { tool_use_id: 'ecs-151' },
          created_at: '2026-07-20T12:20:02Z',
        },
        {
          id: 153,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          role: 'assistant',
          type: 'text',
          reply_to: 150,
          content: {
            type: 'file',
            payload: {
              name: 'agent-notes.png',
              url: '/uploads/images/agent-notes.png',
              size: 512,
              mime_type: 'image/png',
            },
          },
          created_at: '2026-07-20T12:20:03Z',
        },
        {
          id: 154,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          role: 'assistant',
          type: 'text',
          reply_to: 150,
          content: '方案说明见附件。',
          metadata: { catsco_turn_done: 'turn-notes' },
          created_at: '2026-07-20T12:20:04Z',
        },
      ],
    });

    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises();
    });

    const working = container.querySelector('[data-working-only="true"]');
    expect(working?.dataset.computeDeliverableCount).toBe('0');
    const output = container.querySelector('[data-message-id="154"]');
    expect(output?.dataset.artifactsFirst).toBe('true');
    expect(output?.dataset.suppressDeliveryArtifacts).toBe('false');
    expect(output?.dataset.textBlockTexts).toBe('方案说明见附件。');
  });

  it('uses the latest delivery event as the single reply timestamp source', async () => {
    mockAgentPeer();
    api.getMessages.mockResolvedValueOnce({
      messages: [
        {
          id: 120,
          topic_id: 'p2p_1_2',
          from_uid: 1,
          type: 'text',
          content: '导出文件',
          created_at: '2026-07-20T11:02:00Z',
        },
        {
          id: 121,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          type: 'tool_use',
          content: 'write_file',
          metadata: { id: 'write-121' },
          created_at: '2026-07-20T11:02:01Z',
        },
        {
          id: 122,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          role: 'assistant',
          type: 'text',
          content: '文件已经生成。',
          created_at: '2026-07-20T11:02:02Z',
        },
        {
          id: 123,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          role: 'assistant',
          type: 'text',
          content: {
            type: 'file',
            payload: {
              name: 'report.zip',
              url: '/uploads/files/report.zip',
              size: 2048,
              mime_type: 'application/zip',
            },
          },
          created_at: '2026-07-20T11:02:03Z',
        },
      ],
    });

    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises();
    });

    const orderedIDs = Array.from(container.querySelectorAll('.mock-chat-message'))
      .map((message) => message.dataset.messageId);
    expect(orderedIDs).toEqual(['120', '121', '123']);
    const mergedOutput = container.querySelector('[data-message-id="123"]');
    expect(mergedOutput?.dataset.artifactsFirst).toBe('true');
    expect(mergedOutput?.dataset.messageContent).toBe('文件已经生成。');
    expect(mergedOutput?.dataset.contentBlockCount).toBe('2');
    expect(mergedOutput?.dataset.textBlockRoles).toBe('result');
  });

  it('keeps consecutive Agent runs with different turn IDs as separate replies', async () => {
    mockAgentPeer();
    api.getMessages.mockResolvedValueOnce({
      messages: [
        {
          id: 108,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          type: 'tool_use',
          content: 'execute_shell',
          metadata: { id: 'tool-a', turn_id: 'turn-a', input: { command: 'first' } },
          created_at: '2026-07-20T11:01:00Z',
        },
        {
          id: 109,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          role: 'assistant',
          type: 'text',
          content: 'First run finished.',
          metadata: { turn_id: 'turn-a' },
          created_at: '2026-07-20T11:01:01Z',
        },
        {
          id: 110,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          type: 'tool_use',
          content: 'execute_shell',
          metadata: { id: 'tool-b', turn_id: 'turn-b', input: { command: 'second' } },
          created_at: '2026-07-20T11:01:02Z',
        },
        {
          id: 111,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          role: 'assistant',
          type: 'text',
          content: 'Second run finished.',
          metadata: { turn_id: 'turn-b' },
          created_at: '2026-07-20T11:01:03Z',
        },
      ],
    });

    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises();
    });

    expect(container.querySelectorAll('.oc-working-group')).toHaveLength(2);
    expect(Array.from(container.querySelectorAll('.mock-chat-message')).map(
      (message) => message.dataset.messageId,
    )).toEqual(['108', '109', '110', '111']);
    expect(container.querySelector('[data-message-id="109"]')?.dataset.messageContent)
      .toBe('First run finished.');
    expect(container.querySelector('[data-message-id="111"]')?.dataset.messageContent)
      .toBe('Second run finished.');
  });

  it('keeps separate assistant replies apart outside the fallback merge window', async () => {
    mockAgentPeer();
    api.getMessages.mockResolvedValueOnce({
      messages: [
        {
          id: 71,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          role: 'assistant',
          type: 'text',
          content: 'First independent reply.',
          created_at: '2026-07-20T09:24:00Z',
        },
        {
          id: 72,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          role: 'assistant',
          type: 'text',
          content: 'Second independent reply.',
          created_at: '2026-07-20T09:26:00Z',
        },
      ],
    });

    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises();
    });

    expect(container.querySelectorAll('.mock-chat-message')).toHaveLength(2);
  });

  it('does not merge adjacent messages from a human contact', async () => {
    api.getFriends.mockResolvedValueOnce({
      friends: [{ id: 2, username: 'alice', display_name: 'Alice', account_type: 'human' }],
    });
    api.getMessages.mockResolvedValueOnce({
      messages: [
        {
          id: 81,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          type: 'text',
          content: 'First human message.',
          created_at: '2026-07-20T09:24:00Z',
        },
        {
          id: 82,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          type: 'text',
          content: 'Second human message.',
          created_at: '2026-07-20T09:24:10Z',
        },
      ],
    });

    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises();
    });

    expect(container.querySelectorAll('.mock-chat-message')).toHaveLength(2);
  });

  it('renders a question navigator and scrolls to the selected user instruction', async () => {
    api.getMessages.mockResolvedValueOnce({
      messages: [
        { id: 101, seq_id: 101, topic_id: 'p2p_1_2', from_uid: 1, type: 'text', content: 'First question' },
        { id: 102, seq_id: 102, topic_id: 'p2p_1_2', from_uid: 2, type: 'text', content: 'First answer' },
        { id: 103, seq_id: 103, topic_id: 'p2p_1_2', from_uid: 1, type: 'text', content: 'Second question' },
        { id: 104, seq_id: 104, topic_id: 'p2p_1_2', from_uid: 2, type: 'text', content: 'Second answer' },
        { id: 105, seq_id: 105, topic_id: 'p2p_1_2', from_uid: 1, type: 'text', content: 'Third question' },
      ],
    });

    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises();
    });

    const navigator = container.querySelector('[aria-label="对话问题导航"]');
    expect(navigator).not.toBeNull();
    const questionButtons = navigator.querySelectorAll('.cc-question-navigator-item');
    expect(questionButtons).toHaveLength(3);
    expect(questionButtons[1].getAttribute('title')).toContain('Second question');
    const questionListButtons = navigator.querySelectorAll('.cc-question-list-item');
    expect(questionListButtons).toHaveLength(3);
    expect(questionListButtons[1].textContent).toContain('Second question');
    expect(navigator.querySelector('.cc-question-navigator-heading')).toBeNull();
    expect(navigator.querySelector('.cc-question-navigator-dots').nextElementSibling)
      .toBe(navigator.querySelector('.cc-question-navigator-panel'));

    const secondQuestion = container.querySelector('[data-conversation-question="103"]');
    secondQuestion.scrollIntoView = vi.fn();
    await act(async () => {
      Simulate.click(questionListButtons[1]);
    });

    expect(secondQuestion.scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
    expect(questionButtons[1].getAttribute('aria-current')).toBe('true');
    expect(questionListButtons[1].getAttribute('aria-current')).toBe('true');

    const timeline = container.querySelector('.v3-timeline');
    const firstQuestion = container.querySelector('[data-conversation-question="101"]');
    const thirdQuestion = container.querySelector('[data-conversation-question="105"]');
    firstQuestion.scrollIntoView = vi.fn();
    timeline.getBoundingClientRect = vi.fn(() => ({ top: 0, height: 800 }));
    firstQuestion.getBoundingClientRect = vi.fn(() => ({ top: -140 }));
    secondQuestion.getBoundingClientRect = vi.fn(() => ({ top: 200 }));
    thirdQuestion.getBoundingClientRect = vi.fn(() => ({ top: 600 }));
    Object.defineProperties(timeline, {
      scrollHeight: { configurable: true, value: 1040 },
      clientHeight: { configurable: true, value: 800 },
      scrollTop: { configurable: true, writable: true, value: 240 },
    });

    await act(async () => {
      Simulate.click(questionButtons[0]);
      Simulate.scroll(timeline);
    });

    expect(firstQuestion.scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
    expect(questionButtons[0].getAttribute('aria-current')).toBe('true');
    expect(questionButtons[2].hasAttribute('aria-current')).toBe(false);

    await act(async () => {
      Simulate.wheel(timeline);
      Simulate.scroll(timeline);
    });
    expect(questionButtons[2].getAttribute('aria-current')).toBe('true');

    Object.defineProperties(timeline, {
      scrollHeight: { configurable: true, value: 800 },
      clientHeight: { configurable: true, value: 800 },
      scrollTop: { configurable: true, writable: true, value: 0 },
    });
    firstQuestion.getBoundingClientRect = vi.fn(() => ({ top: 100 }));
    secondQuestion.getBoundingClientRect = vi.fn(() => ({ top: 360 }));
    thirdQuestion.getBoundingClientRect = vi.fn(() => ({ top: 640 }));

    await act(async () => {
      Simulate.click(questionButtons[0]);
      Simulate.scroll(timeline);
    });
    expect(questionButtons[0].getAttribute('aria-current')).toBe('true');
  });

  it('tracks the reading position with one IntersectionObserver instead of scanning every anchor on scroll', async () => {
    let observerCallback;
    const observe = vi.fn();
    const disconnect = vi.fn();
    window.IntersectionObserver = vi.fn(function IntersectionObserverMock(callback) {
      observerCallback = callback;
      return { observe, disconnect };
    });
    api.getMessages.mockResolvedValueOnce({
      messages: [
        { id: 201, seq_id: 201, topic_id: 'p2p_1_2', from_uid: 1, type: 'text', content: 'First observed question' },
        { id: 202, seq_id: 202, topic_id: 'p2p_1_2', from_uid: 2, type: 'text', content: 'First observed answer' },
        { id: 203, seq_id: 203, topic_id: 'p2p_1_2', from_uid: 1, type: 'text', content: 'Second observed question' },
      ],
    });

    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises();
    });

    const firstQuestion = container.querySelector('[data-conversation-question="201"]');
    const secondQuestion = container.querySelector('[data-conversation-question="203"]');
    const navigator = container.querySelector('[aria-label="对话问题导航"]');
    const buttons = navigator.querySelectorAll('.cc-question-navigator-item');
    expect(window.IntersectionObserver).toHaveBeenCalledTimes(1);
    expect(observe).toHaveBeenCalledWith(firstQuestion);
    expect(observe).toHaveBeenCalledWith(secondQuestion);

    await act(async () => {
      observerCallback([
        { target: firstQuestion, isIntersecting: false, boundingClientRect: { top: -40 } },
        { target: secondQuestion, isIntersecting: true, boundingClientRect: { top: 180 } },
      ]);
    });

    expect(buttons[1].getAttribute('aria-current')).toBe('true');
  });

  it('indexes older questions only on intent and fetches one nearby page for a jump', async () => {
    const originalScrollHeight = Object.getOwnPropertyDescriptor(
      window.HTMLElement.prototype,
      'scrollHeight',
    );
    const originalClientHeight = Object.getOwnPropertyDescriptor(
      window.HTMLElement.prototype,
      'clientHeight',
    );
    const originalScrollTop = Object.getOwnPropertyDescriptor(
      window.HTMLElement.prototype,
      'scrollTop',
    );
    Object.defineProperty(window.HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get() {
        return this.classList?.contains('v3-timeline') ? 1000 : 0;
      },
    });
    Object.defineProperty(window.HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get() {
        return this.classList?.contains('v3-timeline') ? 500 : 0;
      },
    });
    Object.defineProperty(window.HTMLElement.prototype, 'scrollTop', {
      configurable: true,
      get() {
        return this.classList?.contains('v3-timeline') ? 500 : 0;
      },
      set() {},
    });
    const latestMessages = Array.from({ length: 50 }, (_, index) => ({
      id: 101 + index,
      seq_id: 101 + index,
      topic_id: 'p2p_1_2',
      from_uid: index === 0 || index === 49 ? 1 : 2,
      type: 'text',
      content: index === 0
        ? 'Recent question one'
        : (index === 49 ? 'Recent question two' : `Recent answer ${index}`),
    }));
    const olderMessages = [
      {
        id: 1,
        seq_id: 1,
        topic_id: 'p2p_1_2',
        from_uid: 1,
        type: 'text',
        content: 'Oldest question',
      },
      {
        id: 2,
        seq_id: 2,
        topic_id: 'p2p_1_2',
        from_uid: 2,
        type: 'text',
        content: 'Oldest answer',
      },
    ];
    api.getMessages
      .mockResolvedValueOnce({
        messages: latestMessages,
        has_more: true,
        next_before_id: 101,
      })
      .mockResolvedValueOnce({
        messages: olderMessages,
        has_more: false,
        next_before_id: 1,
      })
      .mockResolvedValueOnce({
        messages: olderMessages,
        has_more: false,
        next_before_id: 1,
      });

    try {
      await mountTopic(root, 'p2p_1_2');
      await act(async () => {
        await flushPromises(16);
      });

      expect(api.getMessages).toHaveBeenCalledWith(
        'p2p_1_2',
        50,
        0,
        true,
        0,
        expect.objectContaining({ signal: expect.any(AbortSignal), timeoutMs: 15000 }),
      );
      expect(api.getMessages.mock.calls.some(
        ([targetTopic, limit, offset, latest, beforeId]) => (
          targetTopic === 'p2p_1_2'
          && limit === 500
          && offset === 50
          && latest === true
          && beforeId === 101
        ),
      )).toBe(false);

      const navigator = container.querySelector('.cc-question-navigator');
      expect(navigator).not.toBeNull();
      await act(async () => {
        Simulate.mouseEnter(navigator);
        await flushPromises();
      });
      expect(api.getMessages).toHaveBeenCalledWith(
        'p2p_1_2',
        500,
        50,
        true,
        101,
        expect.objectContaining({ signal: expect.any(AbortSignal), timeoutMs: 15000 }),
      );

      const questionListButtons = Array.from(
        navigator.querySelectorAll('.cc-question-list-item'),
      );
      const oldestQuestionButton = questionListButtons.find(
        (button) => button.textContent.includes('Oldest question'),
      );
      expect(oldestQuestionButton).not.toBeNull();
      expect(container.querySelector('[data-conversation-question="1"]')).toBeNull();

      await act(async () => {
        Simulate.click(oldestQuestionButton);
        await flushPromises();
      });

      expect(api.getMessages).toHaveBeenCalledWith(
        'p2p_1_2',
        50,
        0,
        true,
        2,
        expect.objectContaining({ signal: expect.any(AbortSignal), timeoutMs: 15000 }),
      );
      const oldestQuestion = container.querySelector('[data-conversation-question="1"]');
      expect(oldestQuestion).not.toBeNull();
      expect(window.HTMLElement.prototype.scrollIntoView)
        .toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });

      const indexRequestCount = api.getMessages.mock.calls
        .filter(([, limit]) => limit === 500)
        .length;
      api.getMessages
        .mockResolvedValueOnce({
          messages: [{ id: 201, topic_id: 'p2p_1_3', from_uid: 3, type: 'text', content: 'Topic B' }],
          has_more: false,
        })
        .mockResolvedValueOnce({
          messages: latestMessages,
          has_more: true,
          next_before_id: 101,
        });
      await mountTopic(root, 'p2p_1_3');
      await act(async () => {
        await flushPromises();
      });
      await mountTopic(root, 'p2p_1_2');
      await act(async () => {
        await flushPromises();
      });

      const restoredNavigator = container.querySelector('.cc-question-navigator');
      expect(restoredNavigator.textContent).toContain('Oldest question');
      await act(async () => {
        Simulate.mouseEnter(restoredNavigator);
        await flushPromises();
      });
      expect(api.getMessages.mock.calls.filter(([, limit]) => limit === 500)).toHaveLength(
        indexRequestCount,
      );
    } finally {
      if (originalScrollHeight) {
        Object.defineProperty(window.HTMLElement.prototype, 'scrollHeight', originalScrollHeight);
      } else {
        delete window.HTMLElement.prototype.scrollHeight;
      }
      if (originalClientHeight) {
        Object.defineProperty(window.HTMLElement.prototype, 'clientHeight', originalClientHeight);
      } else {
        delete window.HTMLElement.prototype.clientHeight;
      }
      if (originalScrollTop) {
        Object.defineProperty(window.HTMLElement.prototype, 'scrollTop', originalScrollTop);
      } else {
        delete window.HTMLElement.prototype.scrollTop;
      }
    }
  });

  it('regenerates a bot reply by resending the preceding user task', async () => {
    api.getMessages.mockResolvedValueOnce({
      messages: [
        {
          id: 70,
          seq_id: 70,
          topic_id: 'p2p_1_2',
          from_uid: 1,
          type: 'text',
          msg_type: 'text',
          content: '检查这段代码',
          created_at: '2026-06-09T00:00:00Z',
        },
        {
          id: 71,
          seq_id: 71,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          role: 'assistant',
          type: 'text',
          msg_type: 'text',
          content: '这是第一次检查结果',
          created_at: '2026-06-09T00:01:00Z',
        },
      ],
    });

    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises();
    });

    const regenerateButton = container.querySelector('.mock-regenerate-message[data-message-id="71"]');
    expect(regenerateButton).not.toBeNull();
    await act(async () => {
      Simulate.click(regenerateButton);
      await flushPromises();
    });

    expect(api.sendMessage).toHaveBeenCalledWith('p2p_1_2', '检查这段代码', undefined);
  });

  it('resends the selected outgoing text once and preserves the draft', async () => {
    sourceJourney.enabled = true;
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    const original = '你好\n这是第二行';
    api.getMessages.mockResolvedValueOnce({ messages: [
      { id: 70, from_uid: 1, type: 'text', content: original },
      { id: 71, from_uid: 1, type: 'text', content: '后来发的消息' },
      { id: 72, from_uid: 2, type: 'text', role: 'assistant', content: '收到' },
    ] });
    await mountTopic(root, 'p2p_1_2');
    const textarea = container.querySelector('textarea.v3-composer-input');
    await act(async () => { typeDraft(textarea, '没写完的草稿'); });
    const action = container.querySelector('[data-search-message-id="70"] [aria-label="重新发送"]');
    expect(action).not.toBeNull();
    expect(container.querySelector('[data-search-message-id="72"] [aria-label="重新发送"]')).toBeNull();
    await act(async () => { action.click(); action.click(); await flushPromises(); });
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
    expect(api.sendMessage).toHaveBeenCalledWith('p2p_1_2', original, undefined);
    expect(textarea.value).toBe('没写完的草稿');
  });

  it.each([true, false])('omits one-shot shortening and keeps the historical preference action for owners (%s)', async (owned) => {
    sourceJourney.enabled = true;
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    api.getAgents.mockResolvedValue({ agents: [{ uid: 2, is_bot: true, is_owner: owned, display_name: 'Pi' }] });
    api.getMessages.mockResolvedValueOnce({ messages: [
      { id: 70, from_uid: 1, type: 'text', content: '给我一些建议' },
      { id: 71, from_uid: 2, type: 'text', role: 'assistant', content: '第一段比较长的回答。' },
      { id: 72, from_uid: 1, type: 'text', reply_to: 71, content: '请把引用的这条回复写得简短一点，保留结论、关键依据和必要条件。' },
      { id: 73, from_uid: 2, type: 'text', role: 'assistant', reply_to: 72, content: '这里是重点。' },
    ] });
    api.getBotDefinitionPrompt.mockResolvedValue({ configured: true, revision: 7, definition: { prompt: { selected: 'custom', customSystemPrompt: '性格：耐心\n回答结构：先说结论\n回复篇幅：详细展开\n回答结构：分步说明' } } });
    await mountTopic(root, 'p2p_1_2');
    const click = element => act(async () => { element.click(); await flushPromises(); });
    let row = container.querySelector('[data-search-message-id="73"]');
    const open = () => click(row.querySelector('[aria-label="更多操作"]'));
    const item = label => [...row.querySelectorAll('[role="menuitem"]')].find(el => el.textContent.includes(label));
    await open();
    if (owned) {
      feedbackConfirm.mockResolvedValueOnce(false);
      await click(item('以后默认'));
      expect(api.updateBotDefinitionPrompt).not.toHaveBeenCalled();
      await open();
      await click(item('以后默认'));
      expect(api.updateBotDefinitionPrompt).toHaveBeenCalledWith('2', 7, { selected: 'custom', customSystemPrompt: '性格：耐心\n回复优先项：尽量简短\n回答结构：分步说明' });
    } else expect(item('以后默认')).toBeUndefined();
    row = container.querySelector('[data-search-message-id="71"]');
    await open();
    expect(item('以后默认')).toBeUndefined();
    expect(item('这条回复简短一点')).toBeUndefined();
    expect(item('制作分享图')).toBeDefined();
    expect(Boolean(item('复制对话'))).toBe(owned);
    expect(api.sendMessage).not.toHaveBeenCalled();
  });

  it('keeps the visible Artifact focus when regenerating a bot reply', async () => {
    const artifact = {
      id: 'lesson-game',
      title: '课堂小游戏',
      kind: 'html',
      url: 'https://artifacts.example.test/by-agent/440/lesson-game/latest/',
      status: 'active',
      publish_version: 2,
      can_delete: true,
    };
    api.getMessages.mockResolvedValueOnce({
      messages: [
        {
          id: 70,
          seq_id: 70,
          topic_id: 'p2p_1_440',
          from_uid: 1,
          type: 'text',
          msg_type: 'text',
          content: '调整这个页面',
          created_at: '2026-08-07T00:00:00Z',
        },
        {
          id: 71,
          seq_id: 71,
          topic_id: 'p2p_1_440',
          from_uid: 440,
          role: 'assistant',
          type: 'text',
          msg_type: 'text',
          content: '已经调整完成',
          created_at: '2026-08-07T00:01:00Z',
        },
      ],
    });
    api.getAgents.mockResolvedValue({
      agents: [{
        uid: 440,
        username: 'artifact-agent',
        display_name: 'Artifact Agent',
        is_bot: true,
        cloud_artifacts_enabled: true,
      }],
    });
    api.getCloudArtifacts.mockResolvedValue({ artifacts: [artifact] });

    await mountTopic(root, 'p2p_1_440', {
      cloudArtifactsRequest: { agentUid: 440, requestId: 1 },
    });
    await act(async () => {
      await flushPromises();
    });
    await act(async () => {
      const artifactsTab = legacyAppsButton(container);
      expect(artifactsTab).not.toBeNull();
      Simulate.click(artifactsTab);
      await flushPromises();
    });
    await act(async () => {
      const previewButton = container.querySelector('button[aria-label="预览 课堂小游戏"]');
      expect(previewButton).not.toBeNull();
      Simulate.click(previewButton);
      await Promise.resolve();
    });

    const regenerateButton = container.querySelector('.mock-regenerate-message[data-message-id="71"]');
    expect(regenerateButton).not.toBeNull();
    await act(async () => {
      Simulate.click(regenerateButton);
      await flushPromises();
    });

    expect(api.createArtifactContextSnapshot).toHaveBeenCalledWith({
      topic_id: 'p2p_1_440',
      artifact_ref: {
        contract_version: 'catsco.artifact-ref.v1',
        id: 'lesson-game',
        displayed_version: 2,
        currently_visible: true,
      },
    }, { timeoutMs: 2200 });
    expect(api.sendMessage).toHaveBeenCalledWith('p2p_1_440', {
      type: 'text',
      content: '调整这个页面',
      metadata: {
        artifact_context_ref: `acr_${'x'.repeat(43)}`,
      },
    }, undefined);
  });

  it('does not expose regenerate for bot replies in a standard group', async () => {
    api.getMessages.mockResolvedValueOnce({
      messages: [
        { id: 70, seq_id: 70, topic_id: 'grp_9', from_uid: 1, type: 'text', content: '检查这段代码' },
        { id: 71, seq_id: 71, topic_id: 'grp_9', from_uid: 2, type: 'text', content: '第一个 Bot 的回复' },
      ],
    });
    api.getGroupInfo.mockResolvedValueOnce({
      group: { id: 9, name: '多 Bot 群', kind: 'standard' },
      members: [
        { user_id: 1, display_name: 'Me', is_bot: false },
        { user_id: 2, display_name: 'Bot A', is_bot: true },
        { user_id: 3, display_name: 'Bot B', is_bot: true },
      ],
    });

    await mountTopic(root, 'grp_9', { isGroup: true, groupId: 9 });
    await act(async () => {
      await flushPromises();
    });

    expect(container.querySelector('.mock-regenerate-message[data-message-id="71"]')).toBeNull();
  });

  it('keeps regenerate available for a single-Agent task', async () => {
    api.getMessages.mockResolvedValueOnce({
      messages: [
        { id: 80, seq_id: 80, topic_id: 'grp_10', from_uid: 1, type: 'text', content: '生成发布说明' },
        { id: 81, seq_id: 81, topic_id: 'grp_10', from_uid: 2, type: 'text', content: '初版发布说明' },
      ],
    });
    api.getGroupInfo.mockResolvedValueOnce({
      group: { id: 10, name: '发布说明任务', kind: 'agent_task', is_agent_task: true },
      members: [
        { user_id: 1, display_name: 'Me', is_bot: false },
        { user_id: 2, display_name: 'Writer', is_bot: true },
      ],
    });

    await mountTopic(root, 'grp_10', { isGroup: true, groupId: 10 });
    await act(async () => {
      await flushPromises();
    });

    expect(container.querySelector('.mock-regenerate-message[data-message-id="81"]')).not.toBeNull();
  });

  it('does not send from the chat composer for an IME Enter reported as keyCode 229', async () => {
    await mountTopic(root, 'p2p_1_2');
    const textarea = container.querySelector('textarea.v3-composer-input');

    await act(async () => {
      typeDraft(textarea, '正在输入中文');
      Simulate.keyDown(textarea, { key: 'Enter', keyCode: 229, which: 229, shiftKey: false });
      await flushPromises();
    });

    expect(api.sendMessage).not.toHaveBeenCalled();
    expect(textarea.value).toBe('正在输入中文');
  });

  it('uses real activity, inactivity and reconnect events for liquid conversation state', async () => {
    vi.useFakeTimers();
    document.documentElement.dataset.theme = 'liquid';
    api.getMessages.mockResolvedValueOnce({ messages: [
      { id: 40, from_uid: 1, type: 'text', content: '填写表格' },
      { id: 41, from_uid: 2, type: 'tool_use', content: 'read_file', metadata: { turn_id: 'run-a' } },
    ] });
    await mountTopic(root, 'p2p_1_2');
    const state = () => container.querySelector('[data-working-only="true"]')?.dataset.executionState;
    expect(state()).toBe('idle'); // History is not proof of ongoing execution.
    await act(async () => wsHandler({ info: { topic: 'p2p_1_2', what: 'kp', from: 'usr2' } }));
    expect(state()).toBe('running');
    await act(async () => { vi.advanceTimersByTime(30_001); await flushPromises(); });
    expect(state()).toBe('idle');
    await act(async () => wsHandler({ _type: 'ws_close' }));
    expect(state()).toBe('disconnected');
    const replay = deferred();
    api.getMessages.mockReturnValueOnce(replay.promise);
    await act(async () => wsHandler({ _type: 'ws_open' }));
    expect(state()).toBe('reconnecting');
    await act(async () => { replay.resolve({ messages: [] }); await flushPromises(); });
    expect(state()).toBe('idle');
    await act(async () => wsHandler({ data: { topic: 'p2p_1_2', from: 'usr2', type: 'stream_delta',
      content: '已填好', metadata: { stream_id: 's-a', turn_id: 'run-a' } } }));
    expect(state()).toBe('running'); // Streaming output is not completion.
    await act(async () => wsHandler({ data: { topic: 'p2p_1_2', from: 'usr2', seq: 42, type: 'text',
      content: '已填好，手机号留空。', role: 'assistant', metadata: { stream_id: 's-a', turn_id: 'run-a' } } }));
    expect(state()).toBe('replied');
    expect(container.querySelectorAll('[data-message-content="已填好，手机号留空。"]')).toHaveLength(1);
  });

  it.each(['unchanged', 'failed', 'pending'])('keeps active work visible with %s reconnect history without another refresh', async outcome => {
    document.documentElement.dataset.theme = 'liquid';
    const topic = 'p2p_1_2';
    const messages = [{ id: 41, from_uid: 2, type: 'tool_use', content: 'read_file', metadata: { run_id: 'run-a' } }];
    api.getMessages.mockResolvedValueOnce({ messages });
    await mountTopic(root, topic);
    const state = () => container.querySelector('[data-working-only="true"]')?.dataset.executionState;
    await publishTaskStatus(topic, 2, 'run-a');
    expect(state()).toBe('running');
    await act(async () => wsHandler({ _type: 'ws_close' }));
    const replay = deferred();
    api.getMessages.mockReturnValueOnce(replay.promise);
    api.getConversations.mockClear();
    await act(async () => wsHandler({ _type: 'ws_open' }));
    if (outcome === 'pending') {
      await publishTaskStatus(topic, 2, 'run-a');
      expect(state()).toBe('running');
    }
    await act(async () => {
      if (outcome === 'failed') replay.reject(new Error('history temporarily unavailable'));
      else replay.resolve({ messages });
      await flushPromises();
    });
    expect(state()).toBe('running');
    expect(api.getConversations).toHaveBeenCalledTimes(1);
  });

  it('does not let a late history response undo a newer disconnect or reconnect', async () => {
    document.documentElement.dataset.theme = 'liquid';
    const topic = 'p2p_1_2';
    const messages = [{ id: 41, from_uid: 2, type: 'tool_use', content: 'read_file', metadata: { run_id: 'run-a' } }];
    api.getMessages.mockResolvedValueOnce({ messages });
    await mountTopic(root, topic);
    const state = () => container.querySelector('[data-working-only="true"]')?.dataset.executionState;
    const first = deferred();
    const second = deferred();
    api.getMessages.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    await act(async () => { wsHandler({ _type: 'ws_close' }); wsHandler({ _type: 'ws_open' }); });
    await act(async () => { wsHandler({ _type: 'ws_close' }); wsHandler({ _type: 'ws_open' }); });
    updateTopicSeq.mockClear();
    const missed = { id: 42, from_uid: 2, type: 'text', content: '断线后补到的回复' };
    await act(async () => { first.resolve({ messages: [missed] }); await flushPromises(); });
    expect(state()).toBe('reconnecting');
    expect(updateTopicSeq).not.toHaveBeenCalledWith(topic, 42);
    await act(async () => wsHandler({ _type: 'ws_close' }));
    await act(async () => {
      second.resolve({ messages: [missed] });
      await flushPromises();
    });
    expect(state()).toBe('disconnected');
    expect(updateTopicSeq).not.toHaveBeenCalledWith(topic, 42);
    expect(container.querySelector('[data-message-id="42"]')).toBeNull();
    api.getMessages.mockResolvedValueOnce({ messages: [missed] });
    await act(async () => { wsHandler({ _type: 'ws_open' }); await flushPromises(); });
    expect(updateTopicSeq).toHaveBeenCalledWith(topic, 42);
    expect(container.querySelectorAll('[data-message-content="断线后补到的回复"]')).toHaveLength(1);
  });

  it('keeps liquid progress visible with thinking hidden and updates repeated snapshots once', async () => {
    document.documentElement.dataset.theme = 'liquid';
    localStorage.setItem('cc_show_thinking', 'false');
    await mountTopic(root, 'p2p_1_2');
    const data = { topic: 'p2p_1_2', from: 'usr2', seq: 141, type: 'text', role: 'assistant',
      content: '先核对资料', content_blocks: [{ type: 'text', text: '先核对资料', presentation_role: 'process' }],
      metadata: { turn_id: 'progress-run' } };
    await act(async () => wsHandler({ data }));
    const group = container.querySelector('[data-working-only="true"]');
    expect(group?.dataset.showThinking).toBe('false');
    expect(group?.dataset.executionState).toBe('running');
    await act(async () => {
      wsHandler({ data: { ...data, content: '已核对资料', content_blocks: [{ type: 'text', text: '已核对资料', presentation_role: 'process' }] } });
      wsHandler({ data: { ...data, content: '已核对资料', content_blocks: [{ type: 'text', text: '已核对资料', presentation_role: 'process' }] } });
    });
    expect(container.querySelectorAll('[data-working-only="true"]')).toHaveLength(1);
    expect(container.querySelector('[data-working-only="true"]').dataset.workingCount).toBe('1');
    expect(container.querySelector('[data-working-only="true"]').dataset.messageContent).toBe('已核对资料');
    localStorage.removeItem('cc_show_thinking');
  });

  it('does not merge different explicit runs under one liquid prompt', async () => {
    document.documentElement.dataset.theme = 'liquid';
    api.getMessages.mockResolvedValueOnce({ messages: [
      { id: 240, from_uid: 1, type: 'text', content: '分析' },
      { id: 241, from_uid: 2, type: 'tool_use', content: 'read', metadata: { turn_id: 'run-a' } },
      { id: 242, from_uid: 2, type: 'tool_use', content: 'read', metadata: { turn_id: 'run-b' } },
      { id: 243, from_uid: 2, type: 'text', role: 'assistant', content: '第二次的结果', metadata: { turn_id: 'run-b' } },
    ] });
    await mountTopic(root, 'p2p_1_2');
    const groups = container.querySelectorAll('[data-working-only="true"]');
    expect(groups).toHaveLength(2);
    expect(groups[0].dataset.executionState).toBe('idle');
    expect(groups[1].dataset.executionState).toBe('replied');
  });

  const publishTaskStatus = (topic, uid, run = 'active-run', state = 'running') => act(async () => {
    wsHandler({ task_status: {
      topic_id: topic, source_uid: uid, run_id: run, state, updated_at: new Date().toISOString(),
    } });
  });

  it('scopes stop feedback to the previous task when the next queued message starts', async () => {
    const topic = 'p2p_1_2';
    const stop = deferred();
    wsSendTaskControl.mockReturnValueOnce(stop.promise);
    await mountTopic(root, topic);
    await publishTaskStatus(topic, 2, 'run-a');
    const input = container.querySelector('.v3-composer-input');
    await act(async () => typeDraft(input, '做成周报'));
    await act(async () => Simulate.keyDown(input, { key: 'Enter' }));
    expect(container.textContent).toContain('排队的消息会继续发送');
    await act(async () => Simulate.click(container.querySelector('[aria-label="停止当前工作"]')));
    await publishTaskStatus(topic, 2, 'run-a', 'cancelled');
    await act(async () => { stop.resolve('cancelled'); await flushPromises(); });
    await publishTaskStatus(topic, 2, 'run-b');
    expect(api.sendMessage).toHaveBeenCalledExactlyOnceWith(topic, expect.objectContaining({ content: '做成周报' }));
    expect(container.textContent).not.toContain('任务已停止。');
    expect(container.textContent).toContain('上一条已停止，正在处理下一条');
    await publishTaskStatus(topic, 2, 'run-b', 'completed');
    expect(container.textContent).not.toContain('正在处理下一条');
  });

  it('reconciles interrupted stop feedback with the connection and late task receipts', async () => {
    const topic = 'p2p_1_2';
    const stop = deferred();
    wsSendTaskControl.mockReturnValueOnce(stop.promise);
    await mountTopic(root, topic);
    await publishTaskStatus(topic, 2);
    await act(async () => Simulate.click(container.querySelector('[aria-label="停止当前工作"]')));
    await act(async () => {
      wsHandler({ _type: 'ws_close' });
      stop.reject(new Error('实时连接已断开，尚未确认停止结果。'));
      await flushPromises();
    });
    expect(container.textContent).toContain('实时连接已断开');
    await act(async () => wsHandler({ _type: 'ws_open' }));
    expect(container.textContent).not.toContain('实时连接已断开');
    expect(container.textContent).toContain('可再次点击停止');
    expect(container.querySelector('[aria-label="停止当前工作"]').disabled).toBe(false);
    await publishTaskStatus(topic, 2, 'active-run', 'cancelled');
    expect(container.textContent).toContain('任务已停止。');
    expect(container.textContent).not.toContain('可再次点击停止');
  });

  it('keeps a liquid execution active until the targeted run exits', async () => {
    document.documentElement.dataset.theme = 'liquid';
    api.getMessages.mockResolvedValueOnce({ messages: [
      { id: 250, from_uid: 1, type: 'text', content: '执行长任务' },
      { id: 251, from_uid: 2, type: 'tool_use', content: 'read', metadata: { turn_id: 'run-a' } },
    ] });
    const pendingStop = deferred();
    wsSendTaskControl.mockReturnValueOnce(pendingStop.promise);
    await mountTopic(root, 'p2p_1_2');
    await publishTaskStatus('p2p_1_2', 2, 'run-a');
    await act(async () => Simulate.click(container.querySelector('button[aria-label="停止当前工作"]')));
    expect(container.querySelector('button[aria-label="正在停止"]').disabled).toBe(true);
    expect(container.textContent).not.toContain('任务已停止。');
    await publishTaskStatus('p2p_1_2', 2, 'run-a', 'cancelled');
    await act(async () => { pendingStop.resolve('cancelled'); await flushPromises(); });
    expect(container.textContent).toContain('任务已停止。');
    expect(container.querySelector('button[aria-label="停止当前工作"]')).toBeNull();
    expect(container.querySelector('textarea').disabled).toBe(false);
  });

  it('associates legacy output without a run identifier with its liquid process group', async () => {
    document.documentElement.dataset.theme = 'liquid';
    api.getMessages.mockResolvedValueOnce({ messages: [
      { id: 550, from_uid: 1, type: 'text', content: '分析' },
      { id: 551, from_uid: 2, type: 'tool_use', content: 'read', metadata: { run_id: 'run-legacy' } },
      { id: 552, from_uid: 2, type: 'text', role: 'assistant', content: '结果' },
    ] });
    await mountTopic(root, 'p2p_1_2');
    expect(container.querySelector('[data-working-only="true"]').dataset.executionState).toBe('replied');
  });

  it('finishes the same liquid run when its final reply arrives after a human follow-up', async () => {
    document.documentElement.dataset.theme = 'liquid';
    api.getMessages.mockResolvedValueOnce({ messages: [
      { id: 650, from_uid: 1, type: 'text', content: '分析' },
      { id: 651, from_uid: 2, type: 'tool_use', content: 'read', metadata: { run_id: 'run-followup' } },
      { id: 652, from_uid: 1, type: 'text', content: '手机号留空' },
      { id: 653, from_uid: 2, type: 'text', role: 'assistant', content: '结果', metadata: { run_id: 'run-followup' } },
    ] });
    await mountTopic(root, 'p2p_1_2');
    expect(container.querySelector('[data-working-only="true"]').dataset.executionState).toBe('replied');
  });

  it.each(['completed', 'failed', 'cancelled'])('uses a matching runtime %s receipt and ignores unrelated or older events', async (state) => {
    document.documentElement.dataset.theme = 'liquid';
    api.getMessages.mockResolvedValueOnce({ messages: [
      { id: 350, from_uid: 1, type: 'text', content: '执行长任务' },
      { id: 351, from_uid: 2, type: 'tool_use', content: 'read', metadata: { run_id: 'run-a' } },
    ] });
    await mountTopic(root, 'p2p_1_2');
    const currentState = () => container.querySelector('[data-working-only="true"]').dataset.executionState;
    await act(async () => wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 3, run_id: 'run-a', state,
      updated_at: '2026-10-14T01:00:00Z' } }));
    expect(currentState()).toBe('idle');
    await act(async () => wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 2, run_id: 'other-run', state,
      updated_at: '2026-10-14T01:00:00Z' } }));
    expect(currentState()).toBe('idle');
    await act(async () => wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 2, run_id: 'run-a', state,
      updated_at: '2026-10-14T01:00:00Z' } }));
    expect(currentState()).toBe(state);
    await act(async () => wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 2, run_id: 'run-a', state: 'running',
      updated_at: '2026-10-14T00:00:00Z' } }));
    expect(currentState()).toBe(state);
  });

  it('restores the matching terminal task receipt after reload without animating stale history', async () => {
    document.documentElement.dataset.theme = 'liquid';
    api.getMessages.mockResolvedValueOnce({ messages: [
      { id: 451, from_uid: 2, type: 'tool_use', content: 'read', metadata: { run_id: 'run-reload' } },
    ] });
    api.getConversations.mockResolvedValueOnce({ conversations: [{ id: 'p2p_1_2', task_status: {
      topic_id: 'p2p_1_2', source_uid: 2, run_id: 'run-reload', state: 'completed', updated_at: '2026-10-14T01:00:00Z',
    } }] });
    await mountTopic(root, 'p2p_1_2');
    await act(async () => flushPromises());
    expect(container.querySelector('[data-working-only="true"]').dataset.executionState).toBe('completed');
  });

  it('applies task_status to run-key-less working groups from the same sender', async () => {
    document.documentElement.dataset.theme = 'liquid';
    api.getMessages.mockResolvedValueOnce({ messages: [
      { id: 750, from_uid: 1, type: 'text', content: '执行长任务' },
      // XiaoBa-style messages carry no run_id/turn_id metadata.
      { id: 751, from_uid: 2, type: 'tool_use', content: 'read' },
    ] });
    await mountTopic(root, 'p2p_1_2');
    const currentState = () => container.querySelector('[data-working-only="true"]').dataset.executionState;
    // A task from a different sender must not leak into this group.
    await act(async () => wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 9, run_id: 'xiaoba-9', state: 'failed',
      updated_at: '2026-10-19T01:00:00Z' } }));
    expect(currentState()).toBe('idle');
    // The same sender's newest task drives the group even without run keys.
    await act(async () => wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 2, run_id: 'xiaoba-1', state: 'running',
      updated_at: '2026-10-19T01:00:00Z' } }));
    expect(currentState()).toBe('running');
    await act(async () => wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 2, run_id: 'xiaoba-1', state: 'completed',
      updated_at: '2026-10-19T01:01:00Z' } }));
    expect(currentState()).toBe('completed');
  });

  it('shows a final reply as completed while the terminal task receipt is delayed', async () => {
    document.documentElement.dataset.theme = 'liquid';
    api.getMessages.mockResolvedValueOnce({ messages: [
      { id: 680, from_uid: 1, type: 'text', content: '执行任务' },
      // XiaoBa-style working messages do not carry the publisher run id.
      { id: 681, from_uid: 2, type: 'tool_use', content: 'read' },
    ] });
    await mountTopic(root, 'p2p_1_2');
    const currentState = () => container.querySelector('[data-working-only="true"]').dataset.executionState;
    await act(async () => wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 2, run_id: 'xiaoba-delayed', state: 'running',
      updated_at: '2026-10-19T01:00:00Z' } }));
    expect(currentState()).toBe('running');
    await act(async () => wsHandler({ data: { topic: 'p2p_1_2', from: 'usr2', seq: 682, type: 'text',
      role: 'assistant', content: '任务结果已完成' } }));
    expect(currentState()).toBe('replied');
  });

  it('keeps an explicit run-keyed group on its own run even when another run finishes', async () => {
    document.documentElement.dataset.theme = 'liquid';
    api.getMessages.mockResolvedValueOnce({ messages: [
      { id: 760, from_uid: 1, type: 'text', content: '执行长任务' },
      { id: 761, from_uid: 2, type: 'tool_use', content: 'read', metadata: { run_id: 'run-explicit' } },
    ] });
    await mountTopic(root, 'p2p_1_2');
    const currentState = () => container.querySelector('[data-working-only="true"]').dataset.executionState;
    // A terminal event for a different run must not fall back onto this group.
    await act(async () => wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 2, run_id: 'run-other', state: 'completed',
      updated_at: '2026-10-19T01:00:00Z' } }));
    expect(currentState()).toBe('idle');
  });

  it('keeps a terminal state when a stale running event arrives afterwards', async () => {
    document.documentElement.dataset.theme = 'liquid';
    api.getMessages.mockResolvedValueOnce({ messages: [
      { id: 770, from_uid: 1, type: 'text', content: '执行' },
      { id: 771, from_uid: 2, type: 'tool_use', content: 'read', metadata: { run_id: 'run-guard' } },
    ] });
    await mountTopic(root, 'p2p_1_2');
    const currentState = () => container.querySelector('[data-working-only="true"]').dataset.executionState;
    await act(async () => wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 2, run_id: 'run-guard', state: 'completed',
      updated_at: '2026-10-19T01:00:00Z' } }));
    expect(currentState()).toBe('completed');
    // A reordered running event with a NEWER server timestamp must not resurrect the run.
    await act(async () => wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 2, run_id: 'run-guard', state: 'running',
      updated_at: '2026-10-19T01:02:00Z' } }));
    expect(currentState()).toBe('completed');
  });

  it.each(['summary', 'websocket'])('waits for fresh history before inferring ownership from a %s receipt', async (source) => {
    document.documentElement.dataset.theme = 'liquid';
    const oldMessages = [
      { id: 951, from_uid: 1, type: 'text', content: 'first request', created_at: '2026-10-19T01:00:00Z' },
      { id: 952, from_uid: 2, type: 'tool_use', content: 'read', created_at: '2026-10-19T01:00:01Z' },
      { id: 953, from_uid: 2, type: 'text', role: 'assistant', content: 'first result', created_at: '2026-10-19T01:01:00Z' },
    ];
    api.getMessages.mockResolvedValueOnce({ messages: oldMessages });
    await mountTopic(root, 'p2p_1_2');
    api.getMessages.mockResolvedValueOnce({ messages: [] });
    await mountTopic(root, 'p2p_1_3');
    const refreshedHistory = deferred();
    const status = { topic_id: 'p2p_1_2', source_uid: 2, run_id: 'second-run', state: 'failed', updated_at: '2026-10-19T01:04:00Z' };
    api.getMessages.mockReturnValueOnce(refreshedHistory.promise);
    if (source === 'summary') {
      api.getConversations.mockResolvedValueOnce({ conversations: [{ id: 'p2p_1_2', task_status: status }] });
    }
    await mountTopic(root, 'p2p_1_2');
    if (source === 'websocket') await act(async () => wsHandler({ task_status: status }));
    const states = () => [...container.querySelectorAll('[data-working-only="true"]')].map(node => node.dataset.executionState);
    expect(states()).toEqual(['replied']);
    await act(async () => {
      refreshedHistory.resolve({ messages: [...oldMessages,
        { id: 954, from_uid: 1, type: 'text', content: 'second request', created_at: '2026-10-19T01:02:00Z' },
        { id: 955, from_uid: 2, type: 'tool_use', content: 'write', created_at: '2026-10-19T01:03:00Z' },
      ] });
      await flushPromises();
    });
    expect(states()).toEqual(['replied', 'failed']);
  });

  it('keeps unkeyed cached history unbound after a failed refresh until retry succeeds', async () => {
    document.documentElement.dataset.theme = 'liquid';
    const oldMessages = [
      { id: 971, from_uid: 1, type: 'text', content: 'first request', created_at: '2026-10-19T01:00:00Z' },
      { id: 972, from_uid: 2, type: 'tool_use', content: 'read', created_at: '2026-10-19T01:00:01Z' },
      { id: 973, from_uid: 2, type: 'text', role: 'assistant', content: 'first result', created_at: '2026-10-19T01:01:00Z' },
    ];
    api.getMessages.mockResolvedValueOnce({ messages: oldMessages });
    await mountTopic(root, 'p2p_1_2');
    api.getMessages.mockResolvedValueOnce({ messages: [] });
    await mountTopic(root, 'p2p_1_3');
    const failedRefresh = deferred();
    api.getMessages.mockReturnValueOnce(failedRefresh.promise);
    api.getConversations.mockResolvedValueOnce({ conversations: [{ id: 'p2p_1_2', task_status: {
      topic_id: 'p2p_1_2', source_uid: 2, run_id: 'second-run', state: 'failed', updated_at: '2026-10-19T01:04:00Z',
    } }] });
    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      failedRefresh.reject(Object.assign(new Error('bad gateway'), { status: 502 }));
      await flushPromises();
    });
    const states = () => [...container.querySelectorAll('[data-working-only="true"]')].map(node => node.dataset.executionState);
    expect(states()).toEqual(['replied']);
    const retriedRefresh = deferred();
    api.getMessages.mockReturnValueOnce(retriedRefresh.promise);
    await act(async () => Simulate.click(container.querySelector('.v3-history-retry')));
    expect(states()).toEqual(['replied']);
    await act(async () => {
      retriedRefresh.resolve({ messages: [...oldMessages,
        { id: 974, from_uid: 1, type: 'text', content: 'second request', created_at: '2026-10-19T01:02:00Z' },
        { id: 975, from_uid: 2, type: 'tool_use', content: 'write', created_at: '2026-10-19T01:03:00Z' },
      ] });
      await flushPromises();
    });
    expect(states()).toEqual(['replied', 'failed']);
  });

  it('still matches explicit run receipts while cached history is refreshing', async () => {
    document.documentElement.dataset.theme = 'liquid';
    const messages = [{ id: 981, from_uid: 2, type: 'tool_use', content: 'read', metadata: { run_id: 'explicit-run' } }];
    api.getMessages.mockResolvedValueOnce({ messages });
    await mountTopic(root, 'p2p_1_2');
    api.getMessages.mockResolvedValueOnce({ messages: [] });
    await mountTopic(root, 'p2p_1_3');
    const refreshedHistory = deferred();
    api.getMessages.mockReturnValueOnce(refreshedHistory.promise);
    api.getConversations.mockResolvedValueOnce({ conversations: [{ id: 'p2p_1_2', task_status: {
      topic_id: 'p2p_1_2', source_uid: 2, run_id: 'explicit-run', state: 'failed', updated_at: '2026-10-19T01:04:00Z',
    } }] });
    await mountTopic(root, 'p2p_1_2');
    expect(container.querySelector('[data-working-only="true"]').dataset.executionState).toBe('failed');
    await act(async () => {
      refreshedHistory.resolve({ messages });
      await flushPromises();
    });
    expect(container.querySelector('[data-working-only="true"]').dataset.executionState).toBe('failed');
  });

  it.each(['stale', 'completed', 'failed', 'cancelled'].flatMap(state => ['explicit', 'inferred'].map(binding => ({ state, binding }))))
  ('preserves a $state terminal receipt with $binding binding when another turn starts', async ({ state, binding }) => {
    vi.useFakeTimers();
    document.documentElement.dataset.theme = 'liquid';
    api.getMessages.mockResolvedValueOnce({ messages: [
      { id: 961, from_uid: 1, type: 'text', content: 'first request' },
      { id: 962, from_uid: 2, type: 'tool_use', content: 'read',
        ...(binding === 'explicit' ? { metadata: { run_id: 'finished-run' } } : {}) },
    ] });
    await mountTopic(root, 'p2p_1_2');
    await act(async () => wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 2, run_id: 'finished-run', state,
      updated_at: '2026-10-19T01:01:00Z' } }));
    const firstState = () => container.querySelector('[data-working-only="true"]').dataset.executionState;
    expect(firstState()).toBe(state);
    await act(async () => wsHandler({ data: { topic: 'p2p_1_2', from: 'usr1', seq: 963, type: 'text', content: 'second request' } }));
    await act(async () => wsHandler({ data: { topic: 'p2p_1_2', from: 'usr2', seq: 964, type: 'tool_use', content: 'write',
      metadata: { run_id: 'new-run' } } }));
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(firstState()).toBe(state);
    await act(async () => wsHandler({ _type: 'ws_close' }));
    expect(firstState()).toBe(state);
  });

  it('accepts a newer run when the current unkeyed working turn resumes', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-19T01:00:00Z'));
    document.documentElement.dataset.theme = 'liquid';
    api.getMessages.mockResolvedValueOnce({ messages: [
      { id: 901, from_uid: 1, type: 'text', content: 'execute task', created_at: '2026-10-19T01:00:00Z' },
      { id: 902, from_uid: 2, type: 'tool_use', content: 'read', created_at: '2026-10-19T01:00:01Z' },
    ] });
    await mountTopic(root, 'p2p_1_2');
    const state = () => container.querySelector('[data-working-only="true"]').dataset.executionState;
    await act(async () => wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 2, run_id: 'first-attempt', state: 'failed',
      updated_at: '2026-10-19T01:01:00Z' } }));
    expect(state()).toBe('failed');
    await act(async () => wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 2, run_id: 'retry-attempt', state: 'running',
      updated_at: '2026-10-19T01:02:00Z' } }));
    await act(async () => wsHandler({ data: { topic: 'p2p_1_2', from: 'usr2', seq: 903, type: 'tool_use', content: 'retry read',
      created_at: '2026-10-19T01:02:01Z' } }));
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(state()).toBe('running');
    await act(async () => wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 2, run_id: 'retry-attempt', state: 'completed',
      updated_at: '2026-10-19T01:03:00Z' } }));
    expect(state()).toBe('completed');
  });

  it('corrects the current inferred binding after an older run is restored first', async () => {
    document.documentElement.dataset.theme = 'liquid';
    const summary = deferred();
    api.getConversations.mockReturnValueOnce(summary.promise);
    api.getMessages.mockResolvedValueOnce({ messages: [
      { id: 911, from_uid: 1, type: 'text', content: 'first request', created_at: '2026-10-19T01:00:00Z' },
      { id: 912, from_uid: 2, type: 'tool_use', content: 'read', created_at: '2026-10-19T01:00:01Z' },
      { id: 913, from_uid: 1, type: 'text', content: 'second request', created_at: '2026-10-19T01:01:00Z' },
      { id: 914, from_uid: 2, type: 'tool_use', content: 'write', created_at: '2026-10-19T01:03:00Z' },
    ] });
    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      summary.resolve({ conversations: [{ id: 'p2p_1_2', task_status: {
        topic_id: 'p2p_1_2', source_uid: 2, run_id: 'first-run', state: 'completed', updated_at: '2026-10-19T01:02:00Z',
      } }] });
      await flushPromises();
    });
    await act(async () => wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 2, run_id: 'second-run', state: 'running',
      updated_at: '2026-10-19T01:03:00Z' } }));
    const states = () => [...container.querySelectorAll('[data-working-only="true"]')].map(node => node.dataset.executionState);
    expect(states()).toEqual(['idle', 'running']);
    await act(async () => wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 2, run_id: 'second-run', state: 'completed',
      updated_at: '2026-10-19T01:04:00Z' } }));
    expect(states()).toEqual(['idle', 'completed']);
  });

  it('does not let an older delayed snapshot replace the current run', async () => {
    document.documentElement.dataset.theme = 'liquid';
    const summary = deferred();
    api.getConversations.mockReturnValueOnce(summary.promise);
    api.getMessages.mockResolvedValueOnce({ messages: [
      { id: 921, from_uid: 1, type: 'text', content: 'request', created_at: '2026-10-19T01:00:00Z' },
      { id: 922, from_uid: 2, type: 'tool_use', content: 'read' },
    ] });
    await mountTopic(root, 'p2p_1_2');
    await act(async () => wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 2, run_id: 'current-run', state: 'running',
      updated_at: '2026-10-19T01:03:00Z' } }));
    await act(async () => {
      summary.resolve({ conversations: [{ id: 'p2p_1_2', task_status: {
        topic_id: 'p2p_1_2', source_uid: 2, run_id: 'old-run', state: 'completed', updated_at: '2026-10-19T01:02:00Z',
      } }] });
      await flushPromises();
    });
    expect(container.querySelector('[data-working-only="true"]').dataset.executionState).toBe('running');
  });

  it('keeps superseded inferred runs owned by their original group', async () => {
    document.documentElement.dataset.theme = 'liquid';
    api.getMessages.mockResolvedValueOnce({ messages: [
      { id: 931, from_uid: 1, type: 'text', content: 'request', created_at: '2026-10-19T01:00:00Z' },
      { id: 932, from_uid: 2, type: 'tool_use', content: 'read', created_at: '2026-10-19T01:00:01Z' },
    ] });
    await mountTopic(root, 'p2p_1_2');
    for (const [run_id, state, updated_at] of [
      ['first-attempt', 'failed', '2026-10-19T01:01:00Z'],
      ['retry-attempt', 'running', '2026-10-19T01:02:00Z'],
      ['retry-attempt', 'completed', '2026-10-19T01:03:00Z'],
    ]) {
      await act(async () => wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 2, run_id, state, updated_at } }));
    }
    const states = () => [...container.querySelectorAll('[data-working-only="true"]')].map(node => node.dataset.executionState);
    expect(states()).toEqual(['completed']);
    await act(async () => wsHandler({ data: { topic: 'p2p_1_2', from: 'usr1', seq: 933, type: 'text', content: 'next request',
      created_at: '2026-10-19T01:04:00Z' } }));
    await act(async () => wsHandler({ data: { topic: 'p2p_1_2', from: 'usr2', seq: 934, type: 'tool_use', content: 'write',
      created_at: '2026-10-19T01:04:01Z' } }));
    await act(async () => wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 2, run_id: 'first-attempt', state: 'failed',
      updated_at: '2026-10-19T01:05:00Z' } }));
    expect(states()).toEqual(['completed', 'running']);
    await act(async () => wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 2, run_id: 'next-run', state: 'completed',
      updated_at: '2026-10-19T01:06:00Z' } }));
    expect(states()).toEqual(['completed', 'completed']);
  });

  it('lets task_status hold the running state beyond the activity timeout', async () => {
    vi.useFakeTimers();
    document.documentElement.dataset.theme = 'liquid';
    api.getMessages.mockResolvedValueOnce({ messages: [
      { id: 780, from_uid: 1, type: 'text', content: '执行长任务' },
      { id: 781, from_uid: 2, type: 'tool_use', content: 'read', metadata: { run_id: 'run-long' } },
    ] });
    await mountTopic(root, 'p2p_1_2');
    const currentState = () => container.querySelector('[data-working-only="true"]').dataset.executionState;
    await act(async () => wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 2, run_id: 'run-long', state: 'running',
      updated_at: '2026-10-19T01:00:00Z' } }));
    // Even without any further conversation activity, the running receipt keeps
    // the group in the running state instead of decaying to idle.
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(currentState()).toBe('running');
  });

  it.each(['completed', 'failed', 'cancelled', 'stale'])('does not apply a later %s receipt to an earlier unkeyed turn', async (state) => {
    document.documentElement.dataset.theme = 'liquid';
    api.getMessages.mockResolvedValueOnce({ messages: [
      { id: 790, from_uid: 1, type: 'text', content: '第一轮' },
      { id: 791, from_uid: 2, type: 'tool_use', content: 'read' },
      { id: 792, from_uid: 2, type: 'text', role: 'assistant', content: '第一轮结果' },
      { id: 793, from_uid: 1, type: 'text', content: '第二轮' },
      { id: 794, from_uid: 2, type: 'tool_use', content: 'write' },
    ] });
    await mountTopic(root, 'p2p_1_2');
    const states = () => [...container.querySelectorAll('[data-working-only="true"]')].map(node => node.dataset.executionState);
    expect(states()).toEqual(['replied', 'idle']);
    await act(async () => wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 2, run_id: 'second-run', state,
      updated_at: new Date().toISOString() } }));
    expect(states()).toEqual(['replied', state]);
  });

  it('retains an inferred task binding when the next receipt arrives before its working group', async () => {
    document.documentElement.dataset.theme = 'liquid';
    api.getMessages.mockResolvedValueOnce({ messages: [
      { id: 800, from_uid: 1, type: 'text', content: '第一轮' },
      { id: 801, from_uid: 2, type: 'tool_use', content: 'read' },
    ] });
    await mountTopic(root, 'p2p_1_2');
    const states = () => [...container.querySelectorAll('[data-working-only="true"]')].map(node => node.dataset.executionState);
    await act(async () => wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 2, run_id: 'first-run', state: 'failed',
      updated_at: '2026-10-19T01:00:00Z' } }));
    expect(states()).toEqual(['failed']);
    await act(async () => wsHandler({ data: { topic: 'p2p_1_2', from: 'usr1', seq: 802, type: 'text', content: '第二轮',
      created_at: '2026-10-19T01:00:30Z' } }));
    await act(async () => wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 2, run_id: 'second-run', state: 'running',
      updated_at: '2026-10-19T01:01:00Z' } }));
    expect(states()).toEqual(['failed']);
    await act(async () => wsHandler({ data: { topic: 'p2p_1_2', from: 'usr2', seq: 803, type: 'tool_use', content: 'write',
      created_at: '2026-10-19T01:01:01Z' } }));
    expect(states()).toEqual(['failed', 'running']);
    await act(async () => wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 2, run_id: 'second-run', state: 'completed',
      updated_at: '2026-10-19T01:02:00Z' } }));
    expect(states()).toEqual(['failed', 'completed']);
  });

  it('does not bind an unclaimed receipt to the previous prompt while awaiting new working messages', async () => {
    document.documentElement.dataset.theme = 'liquid';
    api.getMessages.mockResolvedValueOnce({ messages: [
      { id: 810, from_uid: 1, type: 'text', content: '第一轮' },
      { id: 811, from_uid: 2, type: 'tool_use', content: 'read' },
      { id: 812, from_uid: 2, type: 'text', role: 'assistant', content: '第一轮结果' },
      { id: 813, from_uid: 1, type: 'text', content: '第二轮' },
    ] });
    await mountTopic(root, 'p2p_1_2');
    await act(async () => wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 2, run_id: 'second-run', state: 'failed',
      updated_at: new Date().toISOString() } }));
    expect(container.querySelector('[data-working-only="true"]').dataset.executionState).toBe('replied');
    await act(async () => wsHandler({ data: { topic: 'p2p_1_2', from: 'usr2', seq: 814, type: 'tool_use', content: 'write' } }));
    expect([...container.querySelectorAll('[data-working-only="true"]')].map(node => node.dataset.executionState))
      .toEqual(['replied', 'failed']);
  });

  it('does not restore a previous task onto a newer unkeyed prompt', async () => {
    document.documentElement.dataset.theme = 'liquid';
    api.getMessages.mockResolvedValueOnce({ messages: [
      { id: 820, from_uid: 1, type: 'text', content: '新任务', created_at: '2026-10-19T01:02:00Z' },
      { id: 821, from_uid: 2, type: 'tool_use', content: 'read', created_at: '2026-10-19T01:02:01Z' },
    ] });
    api.getConversations.mockResolvedValueOnce({ conversations: [{ id: 'p2p_1_2', task_status: {
      topic_id: 'p2p_1_2', source_uid: 2, run_id: 'old-run', state: 'completed', updated_at: '2026-10-19T01:00:00Z',
    } }] });
    await mountTopic(root, 'p2p_1_2');
    expect(container.querySelector('[data-working-only="true"]').dataset.executionState).toBe('idle');
  });

  it.each(['running', 'waiting'])('expires an authoritative %s receipt without another server event', async (state) => {
    vi.useFakeTimers();
    document.documentElement.dataset.theme = 'liquid';
    api.getMessages.mockResolvedValueOnce({ messages: [
      { id: 830, from_uid: 1, type: 'text', content: '长任务' },
      { id: 831, from_uid: 2, type: 'tool_use', content: 'read', metadata: { run_id: 'expiring-run' } },
    ] });
    await mountTopic(root, 'p2p_1_2');
    const currentState = () => container.querySelector('[data-working-only="true"]').dataset.executionState;
    await act(async () => wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 2, run_id: 'expiring-run', state,
      updated_at: new Date().toISOString(), expires_at: new Date(Date.now() + 90_000).toISOString() } }));
    await act(async () => { vi.advanceTimersByTime(89_999); });
    expect(currentState()).toBe(state);
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(currentState()).toBe('idle');
  });

  it('reschedules task expiry when the publisher renews its receipt', async () => {
    vi.useFakeTimers();
    document.documentElement.dataset.theme = 'liquid';
    api.getMessages.mockResolvedValueOnce({ messages: [
      { id: 840, from_uid: 1, type: 'text', content: '长任务' },
      { id: 841, from_uid: 2, type: 'tool_use', content: 'read' },
    ] });
    await mountTopic(root, 'p2p_1_2');
    const currentState = () => container.querySelector('[data-working-only="true"]').dataset.executionState;
    const publishRunning = () => wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 2, run_id: 'renewed-run', state: 'running',
      updated_at: new Date().toISOString(), expires_at: new Date(Date.now() + 90_000).toISOString() } });
    await act(async () => publishRunning());
    await act(async () => { vi.advanceTimersByTime(45_000); });
    await act(async () => publishRunning());
    await act(async () => { vi.advanceTimersByTime(45_000); });
    expect(currentState()).toBe('running');
    await act(async () => { vi.advanceTimersByTime(45_000); });
    expect(currentState()).toBe('idle');
  });

  it('ignores an already expired receipt restored after reload', async () => {
    document.documentElement.dataset.theme = 'liquid';
    api.getMessages.mockResolvedValueOnce({ messages: [
      { id: 850, from_uid: 2, type: 'tool_use', content: 'read', metadata: { run_id: 'expired-run' } },
    ] });
    api.getConversations.mockResolvedValueOnce({ conversations: [{ id: 'p2p_1_2', task_status: {
      topic_id: 'p2p_1_2', source_uid: 2, run_id: 'expired-run', state: 'running',
      updated_at: new Date(Date.now() - 120_000).toISOString(), expires_at: new Date(Date.now() - 60_000).toISOString(),
    } }] });
    await mountTopic(root, 'p2p_1_2');
    expect(container.querySelector('[data-working-only="true"]').dataset.executionState).toBe('idle');
  });

  it('schedules the next expiry after the earliest receipt expires', async () => {
    vi.useFakeTimers();
    document.documentElement.dataset.theme = 'liquid';
    api.getMessages.mockResolvedValueOnce({ messages: [
      { id: 860, from_uid: 2, type: 'tool_use', content: 'read', metadata: { run_id: 'later-expiry' } },
    ] });
    await mountTopic(root, 'p2p_1_2');
    const currentState = () => container.querySelector('[data-working-only="true"]').dataset.executionState;
    await act(async () => {
      for (const [run_id, duration] of [['early-expiry', 60_000], ['later-expiry', 120_000]]) {
        wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 2, run_id, state: 'running',
          updated_at: new Date().toISOString(), expires_at: new Date(Date.now() + duration).toISOString() } });
      }
    });
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(currentState()).toBe('running');
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(currentState()).toBe('idle');
  });

  it('keeps a terminal receipt when its previous running deadline passes', async () => {
    vi.useFakeTimers();
    document.documentElement.dataset.theme = 'liquid';
    api.getMessages.mockResolvedValueOnce({ messages: [
      { id: 870, from_uid: 2, type: 'tool_use', content: 'read' },
    ] });
    await mountTopic(root, 'p2p_1_2');
    await act(async () => wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 2, run_id: 'finished-run', state: 'running',
      updated_at: new Date().toISOString(), expires_at: new Date(Date.now() + 60_000).toISOString() } }));
    await act(async () => { vi.advanceTimersByTime(1_000); });
    await act(async () => wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 2, run_id: 'finished-run', state: 'completed',
      updated_at: new Date().toISOString() } }));
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(container.querySelector('[data-working-only="true"]').dataset.executionState).toBe('completed');
  });

  it('clears inferred task bindings and expiry timers on topic changes', async () => {
    vi.useFakeTimers();
    document.documentElement.dataset.theme = 'liquid';
    const history = { messages: [{ id: 880, from_uid: 2, type: 'tool_use', content: 'read' }] };
    api.getMessages.mockResolvedValueOnce(history);
    await mountTopic(root, 'p2p_1_2');
    await act(async () => wsHandler({ task_status: { topic_id: 'p2p_1_2', source_uid: 2, run_id: 'shared-run', state: 'running',
      updated_at: new Date().toISOString(), expires_at: new Date(Date.now() + 60_000).toISOString() } }));
    api.getMessages.mockResolvedValueOnce(history);
    await mountTopic(root, 'grp_10', { isGroup: true, groupId: 10 });
    await act(async () => wsHandler({ task_status: { topic_id: 'grp_10', source_uid: 2, run_id: 'shared-run', state: 'running',
      updated_at: new Date().toISOString(), expires_at: new Date(Date.now() + 120_000).toISOString() } }));
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(container.querySelector('[data-working-only="true"]').dataset.executionState).toBe('running');
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(container.querySelector('[data-working-only="true"]').dataset.executionState).toBe('idle');
  });

  it('applies deltas that arrive within one frame together, and flushes them before the final message', async () => {
    api.getAgents.mockResolvedValueOnce({ agents: [{ uid: 2, is_bot: true, topic_id: 'p2p_1_2', display_name: '达芬奇' }] });
    await mountTopic(root, 'p2p_1_2');
    const delta = (content) => ({ data: { topic: 'p2p_1_2', from: 'usr2', type: 'stream_delta', metadata: { stream_id: 'burst' }, content } });
    await act(async () => { wsHandler(delta('一')); });
    // The first delta after a quiet frame is shown at once.
    expect(container.querySelector('[data-message-content="一"]')).not.toBeNull();
    await act(async () => {
      wsHandler(delta('二'));
      wsHandler(delta('三'));
    });
    expect(container.querySelector('[data-message-content="一"]')).not.toBeNull();
    await nextAnimationFrame();
    expect(container.querySelector('[data-message-content="一二三"]')).not.toBeNull();
    // A buffered delta never lands after the persisted final.
    await act(async () => {
      wsHandler(delta('四'));
      wsHandler({ data: { topic: 'p2p_1_2', from: 'usr2', seq: 760, type: 'text', role: 'assistant', content: '一二三四。', metadata: { stream_id: 'burst' } } });
    });
    await nextAnimationFrame();
    expect(container.querySelector('[data-message-content="一二三四。"]')).not.toBeNull();
    expect(container.querySelector('[data-message-content="一二三四"]')).toBeNull();
  });

  it('scopes reply preview removal to the Agent and keeps final messages', async () => {
    await mountTopic(root, 'p2p_1_2');
    const frame = { topic: 'p2p_1_2', from: 'usr2', type: 'stream_delta', role: 'assistant', content: '预览片段', metadata: { control: 'reply_preview', stream_id: 'agent-reply' } };
    await act(async () => wsHandler({ data: frame }));
    expect(container.querySelector('[data-message-content="预览片段"]')).not.toBeNull();
    const cancel = { ...frame, type: 'stream_cancel', content: '' };
    await act(async () => wsHandler({ data: { ...cancel, from: 'usr3' } }));
    expect(container.querySelector('[data-message-content="预览片段"]')).not.toBeNull();
    await act(async () => wsHandler({ data: cancel }));
    expect(container.querySelector('[data-message-content="预览片段"]')).toBeNull();
    await act(async () => wsHandler({ data: { ...frame, type: 'text', seq: 761, content: '最终回复' } }));
    await act(async () => wsHandler({ data: frame }));
    await nextAnimationFrame();
    expect(container.querySelector('[data-message-content="最终回复"]')).not.toBeNull();
    expect(container.querySelector('[data-message-content="预览片段"]')).toBeNull();
  });

  it('reuses the pending liquid reply component through stream updates and the persisted final', async () => {
    document.documentElement.dataset.theme = 'liquid';
    api.getAgents.mockResolvedValueOnce({ agents: [{ uid: 2, is_bot: true, topic_id: 'p2p_1_2', display_name: '达芬奇' }] });
    await mountTopic(root, 'p2p_1_2');
    await act(async () => { wsHandler({ info: { topic: 'p2p_1_2', what: 'kp', from: 'usr2' } }); });
    const pending = container.querySelector('[data-reply-pending="waiting"]');
    expect(pending).not.toBeNull();
    const delta = { topic: 'p2p_1_2', from: 'usr2', type: 'stream_delta', metadata: { stream_id: 'reply-stream' }, content: '我可以' };
    await act(async () => { wsHandler({ data: delta }); });
    expect(container.querySelector('[data-message-content="我可以"]')).toBe(pending);
    expect(container.querySelector('[data-reply-pending]')).toBeNull();
    await act(async () => { wsHandler({ data: { ...delta, content: '帮你填写。' } }); });
    await nextAnimationFrame();
    expect(container.querySelector('[data-message-content="我可以帮你填写。"]')).toBe(pending);
    await act(async () => { wsHandler({ data: { ...delta, seq: 750, type: 'text', content: '我可以帮你填写。' } }); });
    expect(container.querySelector('[data-message-content="我可以帮你填写。"]')).toBe(pending);
    expect(container.querySelectorAll('.mock-chat-message')).toHaveLength(1);
  });

  it('shows the Agent wait after sending and hands off as soon as reply text starts', async () => {
    const topic = 'p2p_1_2';
    api.getAgents.mockResolvedValue({ agents: [{ uid: 2, topic_id: topic, display_name: '达芬奇' }] });
    await mountTopic(root, topic);
    const composer = container.querySelector('textarea.v3-composer-input');
    await act(async () => typeDraft(composer, '给我一个例子'));
    await act(async () => Simulate.keyDown(composer, { key: 'Enter', shiftKey: false }));
    const pending = container.querySelector('[data-reply-pending="waiting"]');
    expect(pending).not.toBeNull();
    await act(async () => wsHandler({ info: { topic, from: 'usr2', what: 'kp' } }));
    expect(container.querySelectorAll('[data-reply-pending="waiting"]')).toHaveLength(1);
    expect(container.querySelector('.v3-peer-typing')).toBeNull();

    const reply = { topic, from: 'usr2', content: '例如', metadata: { stream_id: 'reply-stream' } };
    await act(async () => wsHandler({ data: { ...reply, type: 'stream_delta' } }));
    expect(container.querySelector('[data-message-content="例如"]')).toBe(pending);
    expect(container.querySelector('[data-reply-pending]')).toBeNull();
    await act(async () => wsHandler({ data: { ...reply, seq: 101, type: 'text' } }));
    expect(container.querySelector('[data-message-content="例如"]')).toBe(pending);
    expect(container.querySelector('[data-reply-pending]')).toBeNull();
    await act(async () => wsHandler({ data: { ...reply, type: 'stream_delta' } }));
    expect(container.querySelectorAll('[data-message-content="例如"]')).toHaveLength(1);
  });

  it.each([true, false])('identifies a new task Agent before the roster loads (first message preview: %s)', async preview => {
    const topic = 'grp_19';
    const first = { topic_id: topic, id: 1, from_uid: 1, type: 'text', content: '新任务' };
    const agents = deferred();
    const members = deferred();
    api.getAgents.mockReturnValue(agents.promise);
    api.getGroupInfo.mockReturnValue(members.promise);
    api.getMessages.mockResolvedValue({ messages: [first] });
    const takeInitialAgentReply = () => ({
      agentUid: 'usr2', messageId: 1, message: preview ? first : undefined,
    });
    await mountTopic(root, topic, { isGroup: true, groupId: 19, takeInitialAgentReply });
    const pending = container.querySelector('[data-reply-pending="waiting"]');
    expect(pending).not.toBeNull();
    await act(async () => wsHandler({ info: { topic, from: 'usr2', what: 'kp' } }));
    expect(container.querySelector('.v3-peer-typing')).toBeNull();
    expect(container.querySelector('[data-reply-pending="waiting"]')).toBe(pending);

    // A different group member still gets a real typing indicator.
    await act(async () => wsHandler({ info: { topic, from: 'usr3', what: 'kp' } }));
    expect(container.querySelector('.v3-peer-typing')).not.toBeNull();
    await act(async () => {
      agents.resolve({ agents: [{ uid: 2, display_name: '助手' }] });
      members.resolve({ members: [{ user_id: 2, is_bot: true }, { user_id: 3 }] });
    });
    await act(async () => wsHandler({ info: { topic, from: 'usr2', what: 'kp' } }));
    expect(container.querySelector('.v3-peer-typing')).toBeNull();
    expect(container.querySelectorAll('[data-reply-pending]')).toHaveLength(1);
  });

  it('shows the acknowledged first message during history loading and reconciles the server id', async () => {
    const topic = 'grp_19';
    const message = { topic_id: topic, id: 1, seq_id: 1, from_uid: 1, type: 'text', content: '开始任务', _liveDelivery: true };
    let finishHistory;
    api.getMessages.mockReturnValueOnce(new Promise(resolve => { finishHistory = resolve; }));
    const takeInitialAgentReply = () => ({ agentUid: 2, messageId: 1, message });
    await mountTopic(root, topic, { isGroup: true, groupId: 19, takeInitialAgentReply });
    expect(container.querySelector('.cc-history-loading')).toBeNull();
    expect(container.querySelectorAll('[data-message-content="开始任务"]')).toHaveLength(1);
    expect(container.querySelector('[data-reply-pending="waiting"]')).not.toBeNull();
    await act(async () => wsHandler({ info: { topic, from: 'usr2', what: 'kp' } }));
    expect(container.querySelector('.v3-peer-typing')).toBeNull();
    await act(async () => finishHistory({ messages: [
      { ...message, id: 812 },
      { id: 813, seq_id: 2, from_uid: 2, type: 'text', content: '已收到' },
    ] }));
    expect(container.querySelectorAll('[data-message-content="开始任务"]')).toHaveLength(1);
    expect(container.querySelector('[data-message-content="已收到"]')).not.toBeNull();
    expect(container.querySelector('[data-message-content="已收到"]').dataset.senderIsBot).toBe('true');
    expect(container.querySelector('.v3-peer-typing')).toBeNull();
    expect(container.querySelector('[data-reply-pending]')).toBeNull();
  });

  it('does not let delayed initial history clear the next prompt’s Agent wait', async () => {
    const topic = 'grp_19';
    const message = { topic_id: topic, id: 1, from_uid: 1, type: 'text', content: '开始任务' };
    const history = deferred();
    api.getMessages.mockReturnValueOnce(history.promise);
    api.getGroupInfo.mockResolvedValue({ members: [{ user_id: 1 }, { user_id: 2, is_bot: true }] });
    const takeInitialAgentReply = () => ({ agentUid: 2, messageId: 1, message });
    await mountTopic(root, topic, { isGroup: true, groupId: 19, takeInitialAgentReply });
    const composer = container.querySelector('textarea.v3-composer-input');
    await act(async () => typeDraft(composer, '补充一条'));
    await act(async () => Simulate.keyDown(composer, { key: 'Enter' }));
    expect(api.sendMessage).toHaveBeenCalled();
    await act(async () => history.resolve({ messages: [
      message, { id: 2, from_uid: 2, type: 'text', content: '第一条的回复' },
    ] }));
    expect(container.querySelector('[data-message-content="第一条的回复"]')).not.toBeNull();
    expect(container.querySelectorAll('[data-reply-pending="waiting"]')).toHaveLength(1);
    await act(async () => wsHandler({ data: { topic, from: 'usr2', seq: 101, type: 'text', content: '补充已收到' } }));
    expect(container.querySelector('[data-reply-pending]')).toBeNull();
  });

  it.each([false, true])('uses the first sent message when opening a new task, with a saved reply: %s', async alreadyReplied => {
    const topic = 'grp_19';
    const first = { id: 100, from_uid: 1, type: 'text', content: '开始任务' };
    const answer = { id: 101, from_uid: 2, type: 'text', content: '已收到' };
    api.getMessages.mockResolvedValue({ messages: alreadyReplied ? [first, answer] : [first] });
    const takeInitialAgentReply = vi.fn().mockReturnValueOnce({ agentUid: 2, messageId: 100 });
    await mountTopic(root, topic, { isGroup: true, groupId: 19, takeInitialAgentReply });
    expect(takeInitialAgentReply).toHaveBeenCalledWith(topic);
    expect(Boolean(container.querySelector('[data-reply-pending="waiting"]'))).toBe(!alreadyReplied);
  });

  it.each(['click', 'Enter'])('queues an ordinary message by default via %s during an active task', async trigger => {
    api.getMessages.mockResolvedValueOnce({
      messages: [
        { id: 40, from_uid: 1, type: 'text', content: '先分析一下', created_at: '2026-07-17T01:00:00Z' },
        { id: 41, from_uid: 2, type: 'thinking', content: '正在分析', created_at: '2026-07-17T01:00:01Z' },
      ],
    });

    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      wsHandler({ info: { topic: 'p2p_1_2', what: 'kp', from: 'usr2' } });
    });

    await publishTaskStatus('p2p_1_2', 2);
    const textarea = container.querySelector('textarea.v3-composer-input');
    expect(textarea.disabled).toBe(false);
    expect(container.querySelector('button[aria-label="停止当前工作"]')).not.toBeNull();

    await act(async () => {
      typeDraft(textarea, '再补充一个条件');
    });
    expect(container.querySelector('button.v3-stop-button[aria-label="停止当前工作"]')).not.toBeNull();
    expect(container.textContent).not.toContain('插入当前任务');
    const queueSend = container.querySelector('.v3-send[aria-label="排队发送"]');
    expect(queueSend?.textContent.trim()).toBe('排队发送');

    await act(async () => {
      if (trigger === 'click') Simulate.click(queueSend);
      else Simulate.keyDown(textarea, { key: 'Enter', shiftKey: false });
      await flushPromises();
    });

    expect(wsSendTaskControl).not.toHaveBeenCalled();
    expect(api.sendMessage).not.toHaveBeenCalled();
    const queue = container.querySelector('.v3-composer-queue');
    expect(queue.nextElementSibling).toBe(container.querySelector('.v3-composer-box'));
    expect(queue.querySelector('.v3-composer-queue-text').textContent).toBe('再补充一个条件');
    expect(queue.querySelector('[aria-label="立即发送"]')).not.toBeNull();
    expect(textarea.value).toBe('');
    expect(container.querySelector('button[aria-label="停止当前工作"]')).not.toBeNull();
  });

  it('sends the reordered composer queue one item per completed task and preserves the next draft', async () => {
    await mountTopic(root, 'p2p_1_2');
    await publishTaskStatus('p2p_1_2', 2);
    const textarea = container.querySelector('.v3-composer-input');
    const enqueue = async text => {
      await act(async () => typeDraft(textarea, text));
      await act(async () => Simulate.click(container.querySelector('.v3-send[aria-label="排队发送"]')));
    };
    const queueTexts = () => [...container.querySelectorAll('.v3-composer-queue-text')].map(row => row.textContent);
    await enqueue('第一条');
    await enqueue('第二条');
    await enqueue('移除这条');
    await act(async () => Simulate.click(container.querySelectorAll('.v3-composer-queue-row')[2].querySelector('[aria-label="移除"]')));
    await act(async () => Simulate.click(container.querySelectorAll('.v3-composer-queue-row')[1].querySelector('[aria-label="上移"]')));
    const firstRow = container.querySelector('.v3-composer-queue-row');
    await act(async () => Simulate.click(firstRow.querySelector('[aria-label="编辑"]')));
    await act(async () => typeDraft(firstRow.querySelector('textarea'), '第二条，已修改'));
    await act(async () => Simulate.click(firstRow.querySelector('[aria-label="保存编辑"]')));
    await act(async () => typeDraft(textarea, '下一条草稿'));
    expect(queueTexts()).toEqual(['第二条，已修改', '第一条']);
    expect(api.sendMessage).not.toHaveBeenCalled();

    await publishTaskStatus('p2p_1_2', 2, 'active-run', 'completed');
    expect(api.sendMessage).toHaveBeenCalledExactlyOnceWith('p2p_1_2', expect.objectContaining({ content: '第二条，已修改', client_msg_id: expect.any(String) }));
    expect(queueTexts()).toEqual(['第一条']);
    expect(container.querySelector('[aria-label="立即发送"]')).toBeNull();
    expect(container.querySelector('.v3-send[aria-label="发送"]')?.disabled).toBe(false);
    await publishTaskStatus('p2p_1_2', 2, 'active-run', 'completed');
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
    await publishTaskStatus('p2p_1_2', 2, 'next-run');
    expect(container.querySelector('[aria-label="立即发送"]')).not.toBeNull();
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
    api.sendMessage.mockResolvedValueOnce({ seq_id: 101 });
    await publishTaskStatus('p2p_1_2', 2, 'next-run', 'completed');
    expect(api.sendMessage).toHaveBeenNthCalledWith(2, 'p2p_1_2', expect.objectContaining({ content: '第一条' }));
    expect(queueTexts()).toEqual([]);
    expect(textarea.value).toBe('下一条草稿');
  });

  it('retains the composer queue by topic and retries a failed immediate send with the same message ID', async () => {
    await mountTopic(root, 'p2p_1_2');
    await publishTaskStatus('p2p_1_2', 2);
    await act(async () => typeDraft(container.querySelector('.v3-composer-input'), '待发消息'));
    await act(async () => Simulate.click(container.querySelector('.v3-send[aria-label="排队发送"]')));
    await mountTopic(root, 'p2p_1_3');
    expect(container.querySelector('.v3-composer-queue')).toBeNull();
    await publishTaskStatus('p2p_1_3', 3, 'other-run', 'completed');
    expect(api.sendMessage).not.toHaveBeenCalled();

    await mountTopic(root, 'p2p_1_2');
    await publishTaskStatus('p2p_1_2', 2);
    const row = container.querySelector('.v3-composer-queue-row');
    expect(row.textContent).toContain('待发消息');
    const send = deferred();
    const fallbackError = () => Object.assign(new Error('Agent 未接受本次补充请求'), {
      code: 'task_control_rejected', taskControlFallback: true,
    });
    wsSendTaskControl.mockRejectedValueOnce(fallbackError());
    api.sendMessage.mockImplementationOnce(() => send.promise);
    await act(async () => Simulate.click(row.querySelector('[aria-label="立即发送"]')));
    expect(row.textContent).toContain('发送中…');
    const textarea = container.querySelector('.v3-composer-input');
    expect(textarea.disabled).toBe(false);
    await act(async () => typeDraft(textarea, '发送期间写的草稿'));
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
    await act(async () => {
      send.reject(new Error('network failed'));
      await flushPromises();
    });
    wsSendTaskControl.mockRejectedValueOnce(fallbackError());
    await act(async () => Simulate.click(row.querySelector('[aria-label="重试发送"]')));
    expect(api.sendMessage.mock.calls[1]).toEqual(api.sendMessage.mock.calls[0]);
    expect(textarea.value).toBe('发送期间写的草稿');
    expect(container.querySelector('.v3-composer-queue')).toBeNull();
  });

  it('inserts an immediately sent queued message into the active episode via task control', async () => {
    await mountTopic(root, 'p2p_1_2');
    await publishTaskStatus('p2p_1_2', 2, 'active-run');
    const textarea = container.querySelector('.v3-composer-input');
    await act(async () => typeDraft(textarea, '用云会不会更快些'));
    await act(async () => Simulate.click(container.querySelector('.v3-send[aria-label="排队发送"]')));
    wsSendTaskControl.mockResolvedValueOnce('consumed');

    const row = container.querySelector('.v3-composer-queue-row');
    await act(async () => {
      Simulate.click(row.querySelector('[aria-label="立即发送"]'));
      await flushPromises();
    });

    expect(wsSendTaskControl).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ topic: 'p2p_1_2', source_uid: 2, run_id: 'active-run' }),
      'followup_task',
      { text: '用云会不会更快些' },
    );
    expect(api.sendMessage).not.toHaveBeenCalled();
    expect(container.querySelector('.v3-composer-queue')).toBeNull();
    expect(container.querySelector('[data-message-content="用云会不会更快些"]')).not.toBeNull();
    expect(container.textContent).toContain('已插入当前任务。');
    expect(container.querySelector('button[aria-label="停止当前工作"]')).not.toBeNull();
  });

  it('falls back to an ordinary message when an immediate follow-up is rejected', async () => {
    await mountTopic(root, 'p2p_1_2');
    await publishTaskStatus('p2p_1_2', 2, 'active-run');
    const textarea = container.querySelector('.v3-composer-input');
    await act(async () => typeDraft(textarea, '改走普通消息'));
    await act(async () => Simulate.click(container.querySelector('.v3-send[aria-label="排队发送"]')));
    wsSendTaskControl.mockRejectedValueOnce(Object.assign(new Error('Agent 未接受本次补充请求'), {
      code: 'task_control_rejected', taskControlFallback: true,
    }));
    api.sendMessage.mockResolvedValueOnce({ seq_id: 501 });

    const row = container.querySelector('.v3-composer-queue-row');
    await act(async () => {
      Simulate.click(row.querySelector('[aria-label="立即发送"]'));
      await flushPromises();
    });

    expect(wsSendTaskControl).toHaveBeenCalledWith(
      expect.objectContaining({ topic: 'p2p_1_2', source_uid: 2, run_id: 'active-run' }),
      'followup_task',
      { text: '改走普通消息' },
    );
    expect(api.sendMessage).toHaveBeenCalledExactlyOnceWith(
      'p2p_1_2',
      expect.objectContaining({ content: '改走普通消息', client_msg_id: expect.any(String) }),
    );
    expect(container.querySelector('.v3-composer-queue')).toBeNull();
  });

  it('keeps the queued item when follow-up consumption is unconfirmed', async () => {
    await mountTopic(root, 'p2p_1_2');
    await publishTaskStatus('p2p_1_2', 2, 'active-run');
    const textarea = container.querySelector('.v3-composer-input');
    await act(async () => typeDraft(textarea, '等待确认的补充'));
    await act(async () => Simulate.click(container.querySelector('.v3-send[aria-label="排队发送"]')));
    wsSendTaskControl.mockRejectedValueOnce(Object.assign(new Error('尚未确认 Agent 已消费补充，草稿已保留。'), {
      code: 'task_control_unconfirmed', taskControlFallback: false,
    }));

    const row = container.querySelector('.v3-composer-queue-row');
    await act(async () => {
      Simulate.click(row.querySelector('[aria-label="立即发送"]'));
      await flushPromises();
    });

    expect(api.sendMessage).not.toHaveBeenCalled();
    expect(container.querySelector('.v3-composer-queue')).not.toBeNull();
    expect(container.querySelector('[aria-label="重试发送"]')).not.toBeNull();
    expect(container.textContent).toContain('草稿已保留');
  });

  it('directly sends to a legacy Agent that only reports working activity', async () => {
    api.getMessages.mockResolvedValueOnce({ messages: [
      { id: 40, from_uid: 1, type: 'text', content: '开始任务', created_at: '2026-07-17T01:00:00Z' },
      { id: 41, from_uid: 2, type: 'thinking', content: '正在处理', created_at: '2026-07-17T01:00:01Z' },
    ] });
    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      wsHandler({ info: { topic: 'p2p_1_2', what: 'kp', from: 'usr2' } });
      typeDraft(container.querySelector('.v3-composer-input'), '正常发给旧版 Agent');
    });
    const send = container.querySelector('.v3-send[aria-label="发送"]');
    expect(send?.disabled).toBe(false);
    await act(async () => Simulate.click(send));
    expect(api.sendMessage).toHaveBeenCalledExactlyOnceWith('p2p_1_2', expect.objectContaining({ content: '正常发给旧版 Agent', client_msg_id: expect.any(String) }), undefined);
    expect(wsSendTaskControl).not.toHaveBeenCalled();
  });

  it('uses ordinary Enter send in an inactive topic after leaving an active task', async () => {
    await mountTopic(root, 'p2p_1_2');
    await publishTaskStatus('p2p_1_2', 2);
    await mountTopic(root, 'p2p_1_3');
    await publishTaskStatus('p2p_1_2', 2);
    const textarea = container.querySelector('textarea.v3-composer-input');
    await act(async () => typeDraft(textarea, '另一个会话的消息'));
    expect(container.querySelector('.v3-send[aria-label="发送"]')?.disabled).toBe(false);

    await act(async () => Simulate.keyDown(textarea, { key: 'Enter', shiftKey: false }));

    expect(api.sendMessage).toHaveBeenCalledWith('p2p_1_3', expect.objectContaining({ content: '另一个会话的消息', client_msg_id: expect.any(String) }), undefined);
    expect(wsSendTaskControl).not.toHaveBeenCalled();
    expect(container.querySelector('.cc-conversation-notice')).toBeNull();
  });

  it('uses ordinary send to retrieve phone uploads that arrive just before sending during an active task', async () => {
    await mountTopic(root, 'p2p_1_2', { composerDraftStore: draftWithPhoneUpload() });
    await publishTaskStatus('p2p_1_2', 2);
    const textarea = container.querySelector('textarea.v3-composer-input');
    await act(async () => typeDraft(textarea, '处理手机上传的文件'));
    api.getMobileUploadSession.mockResolvedValueOnce({ session_id: 'abc123', files: [{
      file_key: 'late.jpg', url: '/uploads/images/late.jpg', name: 'late.jpg', size: 1024,
      type: 'image', mime_type: 'image/jpeg',
    }] });
    const primarySend = container.querySelector('.v3-send[aria-label="发送"]');
    expect(primarySend?.disabled).toBe(false);

    await act(async () => Simulate.click(primarySend));

    expect(api.sendMessage).toHaveBeenCalledWith('p2p_1_2', expect.objectContaining({
      content: '处理手机上传的文件',
      content_blocks: expect.arrayContaining([expect.objectContaining({ type: 'image' })]),
    }), undefined);
    expect(wsSendTaskControl).not.toHaveBeenCalled();
  });

  it('returns the composer to send mode after the stopped run reports its terminal state', async () => {
    api.getMessages.mockResolvedValueOnce({
      messages: [
        { id: 50, from_uid: 1, type: 'text', content: '执行长任务', created_at: '2026-07-17T02:00:00Z' },
        { id: 51, from_uid: 2, type: 'tool_use', content: '执行工具', created_at: '2026-07-17T02:00:01Z' },
      ],
    });
    wsSendTaskControl.mockResolvedValueOnce('cancelled');

    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      wsHandler({ info: { topic: 'p2p_1_2', what: 'kp', from: 'usr2' } });
    });
    await publishTaskStatus('p2p_1_2', 2);

    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="停止当前工作"]'));
      await flushPromises();
    });

    await publishTaskStatus('p2p_1_2', 2, 'active-run', 'cancelled');
    expect(wsSendTaskControl).toHaveBeenCalledWith(expect.objectContaining({ topic: 'p2p_1_2', source_uid: 2, run_id: 'active-run' }), 'stop_task', expect.any(Object));
    expect(container.querySelector('button[aria-label="停止当前工作"]')).toBeNull();
    expect(container.querySelector('button[aria-label="发送"]')).not.toBeNull();
    expect(container.querySelector('textarea.v3-composer-input').disabled).toBe(false);
  });

  it.each(['accepted', 'rejected'])('ignores a late %s stop result after switching topics', async (outcome) => {
    api.getMessages.mockResolvedValueOnce({
      messages: [
        { id: 50, from_uid: 1, type: 'text', content: '执行长任务', created_at: '2026-07-17T02:00:00Z' },
        { id: 51, from_uid: 2, type: 'tool_use', content: '执行工具', created_at: '2026-07-17T02:00:01Z' },
      ],
    });
    const pendingStop = deferred();
    wsSendTaskControl.mockReturnValueOnce(pendingStop.promise);
    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      wsHandler({ info: { topic: 'p2p_1_2', what: 'kp', from: 'usr2' } });
    });
    await publishTaskStatus('p2p_1_2', 2);
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="停止当前工作"]'));
    });

    api.getMessages.mockResolvedValueOnce({
      messages: [
        { id: 60, from_uid: 1, type: 'text', content: '另一个任务', created_at: '2026-07-17T02:00:02Z' },
        { id: 61, from_uid: 3, type: 'tool_use', content: '执行工具', created_at: '2026-07-17T02:00:03Z' },
      ],
    });
    await mountTopic(root, 'p2p_1_3');
    await act(async () => {
      wsHandler({ info: { topic: 'p2p_1_3', what: 'kp', from: 'usr3' } });
    });
    await publishTaskStatus('p2p_1_3', 3);
    expect(container.querySelector('button[aria-label="停止当前工作"]')).not.toBeNull();
    await act(async () => {
      if (outcome === 'accepted') pendingStop.resolve('cancelled');
      else pendingStop.reject(new Error('old topic stop rejected'));
      await flushPromises();
    });
    expect(container.querySelector('button[aria-label="停止当前工作"]')).not.toBeNull();
    expect(container.textContent).not.toContain('old topic stop rejected');
  });

  it('does not let a group member stop an agent response requested by someone else', async () => {
    api.getGroupInfo.mockResolvedValueOnce({
      group: { id: 80, name: 'Agent Room', has_bot: true },
      members: [
        { user_id: 1, display_name: 'Me', is_bot: false },
        { user_id: 7, display_name: 'Alice', is_bot: false },
        { user_id: 42, display_name: 'Saturday', is_bot: true },
      ],
    });
    api.getMessages.mockResolvedValueOnce({
      messages: [
        { id: 52, from_uid: 7, type: 'text', content: '@Saturday 帮我分析', created_at: '2026-07-17T02:00:00Z' },
        { id: 53, from_uid: 42, type: 'thinking', content: '正在分析', created_at: '2026-07-17T02:00:01Z' },
      ],
    });

    await mountTopic(root, 'grp_80', { isGroup: true, groupId: 80 });
    await act(async () => {
      await flushPromises();
      wsHandler({ info: { topic: 'grp_80', what: 'kp', from: 'usr42' } });
    });
    await publishTaskStatus('grp_80', 42);

    expect(container.querySelector('button[aria-label="停止当前工作"]')).toBeNull();
    const textarea = container.querySelector('textarea.v3-composer-input');
    await act(async () => typeDraft(textarea, '其他成员的任务'));
    expect(container.querySelector('.v3-send[aria-label="发送"]')?.disabled).toBe(false);
    expect(container.querySelector('.v3-live-input-status')?.textContent).toContain('CatsCo 正在回复其他成员');
    expect(wsSendTaskControl).not.toHaveBeenCalled();
  });

  it('lets the requesting group member stop their own agent response', async () => {
    api.getGroupInfo.mockResolvedValueOnce({
      group: { id: 81, name: 'Agent Room', has_bot: true },
      members: [
        { user_id: 1, display_name: 'Me', is_bot: false },
        { user_id: 7, display_name: 'Alice', is_bot: false },
        { user_id: 42, display_name: 'Saturday', is_bot: true },
      ],
    });
    api.getMessages.mockResolvedValueOnce({
      messages: [
        { id: 54, from_uid: 1, type: 'text', content: '@Saturday 帮我分析', created_at: '2026-07-17T02:10:00Z' },
        { id: 55, from_uid: 42, type: 'thinking', content: '正在分析', created_at: '2026-07-17T02:10:01Z' },
      ],
    });

    await mountTopic(root, 'grp_81', { isGroup: true, groupId: 81 });
    await act(async () => {
      await flushPromises();
      wsHandler({ info: { topic: 'grp_81', what: 'kp', from: 'usr42' } });
    });
    expect(container.querySelector('.v3-live-input-status')?.textContent).toBe('CatsCo 正在处理。');
    expect(container.querySelector('.v3-peer-typing')).toBeNull();
    await publishTaskStatus('grp_81', 42);

    expect(container.querySelector('button[aria-label="停止当前工作"]')).not.toBeNull();
    const textarea = container.querySelector('textarea.v3-composer-input');
    await act(async () => typeDraft(textarea, '补充我发起的任务'));
    expect(container.querySelector('.v3-send[aria-label="排队发送"]')?.disabled).toBe(false);
    expect(container.querySelector('.v3-live-input-status')?.textContent).toContain('可点击红色按钮停止');
  });

  it('keeps stop available in a one-user one-agent task when history has no initiator message', async () => {
    api.getGroupInfo.mockResolvedValueOnce({
      group: { id: 82, name: 'Solo Agent Task', has_bot: true, is_agent_task: true },
      members: [
        { user_id: 1, display_name: 'Me', is_bot: false },
        { user_id: 42, display_name: 'Saturday', is_bot: true },
      ],
    });
    api.getMessages.mockResolvedValueOnce({
      messages: [
        { id: 56, from_uid: 42, type: 'thinking', content: '正在处理', created_at: '2026-07-17T02:20:01Z' },
      ],
    });

    await mountTopic(root, 'grp_82', { isGroup: true, groupId: 82 });
    await act(async () => {
      await flushPromises();
      wsHandler({ info: { topic: 'grp_82', what: 'kp', from: 'usr42' } });
    });
    await publishTaskStatus('grp_82', 42);

    expect(container.querySelector('button[aria-label="停止当前工作"]')).not.toBeNull();
    expect(container.querySelector('.v3-live-input-status')?.textContent).toContain('可点击红色按钮停止');
  });

  it('removes stop access when a third member joins an active two-member task', async () => {
    api.getGroupInfo
      .mockResolvedValueOnce({
        group: { id: 83, name: 'Solo Agent Task', has_bot: true, is_agent_task: true },
        members: [
          { user_id: 1, display_name: 'Me', is_bot: false },
          { user_id: 42, display_name: 'Saturday', is_bot: true },
        ],
      })
      .mockResolvedValueOnce({
        group: { id: 83, name: 'Shared Agent Task', has_bot: true, is_agent_task: true },
        members: [
          { user_id: 1, display_name: 'Me', is_bot: false },
          { user_id: 7, display_name: 'Alice', is_bot: false },
          { user_id: 42, display_name: 'Saturday', is_bot: true },
        ],
      });
    api.getMessages.mockResolvedValueOnce({
      messages: [
        { id: 57, from_uid: 42, type: 'thinking', content: '正在处理', created_at: '2026-07-17T02:30:01Z' },
      ],
    });

    await mountTopic(root, 'grp_83', { isGroup: true, groupId: 83 });
    await act(async () => {
      await flushPromises();
      wsHandler({ info: { topic: 'grp_83', what: 'kp', from: 'usr42' } });
    });
    await publishTaskStatus('grp_83', 42);

    expect(container.querySelector('button[aria-label="停止当前工作"]')).not.toBeNull();
    expect(container.querySelector('.v3-live-input-status')?.textContent).toContain('可点击红色按钮停止');

    await act(async () => {
      wsHandler({ pres: { topic: 'grp_83', what: 'members_invited' } });
      await flushPromises();
    });

    expect(container.querySelector('button[aria-label="停止当前工作"]')).toBeNull();
    expect(container.querySelector('.v3-live-input-status')?.textContent).toContain('CatsCo 正在回复其他成员');
  });

  it('keeps the stop action available when cancel delivery fails', async () => {
    api.getMessages.mockResolvedValueOnce({
      messages: [
        { id: 60, from_uid: 1, type: 'text', content: '执行长任务', created_at: '2026-07-17T03:00:00Z' },
        { id: 61, from_uid: 2, type: 'thinking', content: '处理中', created_at: '2026-07-17T03:00:01Z' },
      ],
    });
    wsSendTaskControl.mockRejectedValueOnce(new Error('socket closed'));

    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      wsHandler({ info: { topic: 'p2p_1_2', what: 'kp', from: 'usr2' } });
    });
    await publishTaskStatus('p2p_1_2', 2);

    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="停止当前工作"]'));
      await flushPromises();
    });

    const stopButton = container.querySelector('button[aria-label="停止当前工作"]');
    expect(stopButton).not.toBeNull();
    expect(stopButton.disabled).toBe(false);
    expect(container.textContent).toContain('socket closed');
  });

  it('keeps stop available after typing expires while the run is still active', async () => {
    api.getMessages.mockResolvedValueOnce({
      messages: [
        { id: 70, from_uid: 1, type: 'text', content: '执行长任务', created_at: '2026-07-17T04:00:00Z' },
        { id: 71, from_uid: 2, type: 'tool_use', content: '处理中', created_at: '2026-07-17T04:00:01Z' },
      ],
    });
    await mountTopic(root, 'p2p_1_2');

    await act(async () => {
      wsHandler({ info: { topic: 'p2p_1_2', what: 'kp', from: 'usr2' } });
    });
    await publishTaskStatus('p2p_1_2', 2);
    expect(container.querySelector('button[aria-label="停止当前工作"]')).not.toBeNull();

    await act(async () => wsHandler({ info: { topic: 'p2p_1_2', what: 'no-kp', from: 'usr2' } }));
    expect(container.querySelector('button[aria-label="停止当前工作"]')).not.toBeNull();
  });

  it('restores active task stop and queue controls from conversation summaries outside the liquid theme', async () => {
    const previousTheme = document.documentElement.dataset.theme;
    const previousLiquidVariant = document.documentElement.dataset.liquidVariant;
    document.documentElement.dataset.theme = 'light';
    delete document.documentElement.dataset.liquidVariant;
    try {
      api.getGroupInfo.mockResolvedValueOnce({
        group: { id: 84, name: 'Solo Agent Task', has_bot: true, is_agent_task: true },
        members: [
          { user_id: 1, display_name: 'Me', is_bot: false },
          { user_id: 42, display_name: 'Saturday', is_bot: true },
        ],
      });
      api.getMessages.mockResolvedValueOnce({
        messages: [
          { id: 72, from_uid: 1, type: 'text', content: '执行长任务', created_at: '2026-07-17T04:10:00Z' },
          { id: 73, from_uid: 42, type: 'tool_use', content: '处理中', created_at: '2026-07-17T04:10:01Z' },
        ],
      });
      api.getConversations.mockResolvedValueOnce({
        conversations: [{
          id: 'grp_84',
          task_status: {
            topic_id: 'grp_84',
            source_uid: 42,
            run_id: 'solo-reopen-run',
            state: 'running',
            updated_at: new Date().toISOString(),
            expires_at: new Date(Date.now() + 60_000).toISOString(),
          },
        }],
      });

      await mountTopic(root, 'grp_84', { isGroup: true, groupId: 84 });
      await act(async () => {
        await flushPromises();
        wsHandler({ info: { topic: 'grp_84', what: 'kp', from: 'usr42' } });
      });

      expect(container.querySelector('button[aria-label="停止当前工作"]')).not.toBeNull();
      expect(container.querySelector('.v3-live-input-status')?.textContent).toContain('可点击红色按钮停止');
      expect(container.querySelector('.v3-live-input-status')?.textContent).not.toContain('正在回复其他成员');
      const textarea = container.querySelector('textarea.v3-composer-input');
      await act(async () => typeDraft(textarea, '补充下一步'));
      expect(container.querySelector('.v3-send[aria-label="排队发送"]')).not.toBeNull();
    } finally {
      if (previousTheme) document.documentElement.dataset.theme = previousTheme;
      else delete document.documentElement.dataset.theme;
      if (previousLiquidVariant) document.documentElement.dataset.liquidVariant = previousLiquidVariant;
      else delete document.documentElement.dataset.liquidVariant;
    }
  });

  it('restores active task controls after websocket reconnect outside the liquid theme', async () => {
    const previousTheme = document.documentElement.dataset.theme;
    const previousLiquidVariant = document.documentElement.dataset.liquidVariant;
    document.documentElement.dataset.theme = 'light';
    delete document.documentElement.dataset.liquidVariant;
    try {
      api.getGroupInfo.mockResolvedValueOnce({
        group: { id: 85, name: 'Solo Agent Task', has_bot: true, is_agent_task: true },
        members: [
          { user_id: 1, display_name: 'Me', is_bot: false },
          { user_id: 42, display_name: 'Saturday', is_bot: true },
        ],
      });
      api.getMessages.mockResolvedValueOnce({
        messages: [
          { id: 74, from_uid: 1, type: 'text', content: '执行长任务', created_at: '2026-07-17T04:15:00Z' },
          { id: 75, from_uid: 42, type: 'thinking', content: '处理中', created_at: '2026-07-17T04:15:01Z' },
        ],
      });
      api.getConversations
        .mockResolvedValueOnce({ conversations: [] })
        .mockResolvedValueOnce({
          conversations: [{
            id: 'grp_85',
            task_status: {
              topic_id: 'grp_85',
              source_uid: 42,
              run_id: 'reconnect-run',
              state: 'running',
              updated_at: new Date().toISOString(),
              expires_at: new Date(Date.now() + 60_000).toISOString(),
            },
          }],
        });

      await mountTopic(root, 'grp_85', { isGroup: true, groupId: 85 });
      await act(async () => {
        await flushPromises();
        wsHandler({ info: { topic: 'grp_85', what: 'kp', from: 'usr42' } });
      });
      expect(container.querySelector('button[aria-label="停止当前工作"]')).toBeNull();
      expect(container.querySelector('.v3-live-input-status')?.textContent).toBe('CatsCo 正在处理。');

      await act(async () => {
        wsHandler({ _type: 'ws_close' });
        wsHandler({ _type: 'ws_open' });
        await flushPromises();
      });

      expect(container.querySelector('button[aria-label="停止当前工作"]')).not.toBeNull();
      expect(container.querySelector('.v3-live-input-status')?.textContent).toContain('可点击红色按钮停止');
    } finally {
      if (previousTheme) document.documentElement.dataset.theme = previousTheme;
      else delete document.documentElement.dataset.theme;
      if (previousLiquidVariant) document.documentElement.dataset.liquidVariant = previousLiquidVariant;
      else delete document.documentElement.dataset.liquidVariant;
    }
  });

  it('does not claim the agent is replying to another member in a solo group task when task status is unavailable', async () => {
    api.getGroupInfo.mockResolvedValueOnce({
      group: { id: 86, name: 'Solo Agent Task', has_bot: true, is_agent_task: true },
      members: [
        { user_id: 1, display_name: 'Me', is_bot: false },
        { user_id: 42, display_name: 'Saturday', is_bot: true },
      ],
    });
    api.getMessages.mockResolvedValueOnce({
      messages: [
        { id: 76, from_uid: 1, type: 'text', content: '执行长任务', created_at: '2026-07-17T04:20:00Z' },
        { id: 77, from_uid: 42, type: 'thinking', content: '正在处理', created_at: '2026-07-17T04:20:01Z' },
      ],
    });

    await mountTopic(root, 'grp_86', { isGroup: true, groupId: 86 });
    await act(async () => {
      await flushPromises();
      wsHandler({ info: { topic: 'grp_86', what: 'kp', from: 'usr42' } });
    });

    expect(container.querySelector('button[aria-label="停止当前工作"]')).toBeNull();
    expect(container.querySelector('.v3-live-input-status')?.textContent).toBe('CatsCo 正在处理。');
  });

  it('does not claim the agent is replying to another member for the requesting user in a multi-member group when task status is unavailable', async () => {
    api.getGroupInfo.mockResolvedValueOnce({
      group: { id: 87, name: 'Agent Room', has_bot: true },
      members: [
        { user_id: 1, display_name: 'Me', is_bot: false },
        { user_id: 7, display_name: 'Alice', is_bot: false },
        { user_id: 42, display_name: 'Saturday', is_bot: true },
      ],
    });
    api.getMessages.mockResolvedValueOnce({
      messages: [
        { id: 78, from_uid: 1, type: 'text', content: '@Saturday 帮我分析', created_at: '2026-07-17T04:25:00Z' },
        { id: 79, from_uid: 42, type: 'thinking', content: '正在分析', created_at: '2026-07-17T04:25:01Z' },
      ],
    });

    await mountTopic(root, 'grp_87', { isGroup: true, groupId: 87 });
    await act(async () => {
      await flushPromises();
      wsHandler({ info: { topic: 'grp_87', what: 'kp', from: 'usr42' } });
    });

    expect(container.querySelector('button[aria-label="停止当前工作"]')).toBeNull();
    expect(container.querySelector('.v3-live-input-status')?.textContent).toBe('CatsCo 正在处理。');
  });

  it('lists all bots plus the all-bots option from the current group after typing @', async () => {
    api.getGroupInfo.mockResolvedValueOnce({
      group: { id: 80, name: 'Agent Room' },
      members: [
        { user_id: 1, display_name: 'Me', is_bot: false },
        { user_id: 7, display_name: 'Alice', username: 'alice', is_bot: false },
        { user_id: 42, display_name: 'Saturday', username: 'bot-saturday', is_bot: true },
        { user_id: 43, display_name: 'Wanyu', username: 'catsco-agent-worker1', is_bot: true },
      ],
    });

    await mountTopic(root, 'grp_80', { isGroup: true, groupId: 80 });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const textarea = container.querySelector('textarea.v3-composer-input');
    await act(async () => {
      typeDraft(textarea, '@');
    });

    const options = [...container.querySelectorAll('.oc-mention-item')];
    expect(options).toHaveLength(3);
    expect(options.map((option) => option.textContent)).toEqual([
      '所有人全部机器人',
      'Saturday@usr42',
      'Wanyu@usr43',
    ]);
    expect(container.querySelector('.oc-mention-picker')?.textContent).not.toContain('Alice');
  });

  it('refreshes mentionable bots after the current group membership changes', async () => {
    api.getGroupInfo
      .mockResolvedValueOnce({
        group: { id: 80, name: 'Agent Room' },
        members: [
          { user_id: 1, display_name: 'Me', is_bot: false },
          { user_id: 42, display_name: 'Saturday', username: 'bot-saturday', is_bot: true },
        ],
      })
      .mockResolvedValueOnce({
        group: { id: 80, name: 'Agent Room' },
        members: [
          { user_id: 1, display_name: 'Me', is_bot: false },
          { user_id: 42, display_name: 'Saturday', username: 'bot-saturday', is_bot: true },
          { user_id: 43, display_name: 'Wanyu', username: 'catsco-agent-worker1', is_bot: true },
        ],
      });

    await mountTopic(root, 'grp_80', { isGroup: true, groupId: 80 });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      wsHandler({ pres: { topic: 'grp_80', src: 'grp_80', what: 'members_invited' } });
      await Promise.resolve();
      await Promise.resolve();
    });

    const textarea = container.querySelector('textarea.v3-composer-input');
    await act(async () => {
      typeDraft(textarea, '@');
    });

    const options = [...container.querySelectorAll('.oc-mention-item')];
    expect(api.getGroupInfo).toHaveBeenCalledTimes(2);
    expect(options.map((option) => option.textContent)).toEqual([
      '所有人全部机器人',
      'Saturday@usr42',
      'Wanyu@usr43',
    ]);
  });

  it('inserts and sends the structured all-bots mention from the picker', async () => {
    api.getGroupInfo.mockResolvedValueOnce({
      group: { id: 80, name: 'Agent Room' },
      members: [
        { user_id: 42, display_name: 'Saturday', username: 'bot-saturday', is_bot: true },
        { user_id: 43, display_name: 'Wanyu', username: 'catsco-agent-worker1', is_bot: true },
      ],
    });

    await mountTopic(root, 'grp_80', { isGroup: true, groupId: 80 });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const textarea = container.querySelector('textarea.v3-composer-input');
    await act(async () => {
      typeDraft(textarea, '@所有');
    });
    expect(container.querySelectorAll('.oc-mention-item')).toHaveLength(1);
    expect(container.querySelector('.oc-mention-item')?.textContent).toBe('所有人全部机器人');

    await act(async () => {
      Simulate.keyDown(textarea, { key: 'Enter', shiftKey: false });
      await Promise.resolve();
    });
    expect(textarea.value).toBe('@所有人 ');

    await act(async () => {
      typeDraft(textarea, '@所有人 一起处理');
    });
    await act(async () => {
      Simulate.keyDown(textarea, { key: 'Enter', shiftKey: false });
      await flushPromises();
    });

    expect(api.sendMessage).toHaveBeenCalledWith(
      'grp_80',
      expect.objectContaining({ content: '@所有人 一起处理', client_msg_id: expect.any(String) }),
      undefined,
      ['all'],
    );
  });

  it('does not send structured mentions for hand-typed uid-like text', async () => {
    await mountTopic(root, 'grp_80', { isGroup: true, groupId: 80 });

    const textarea = container.querySelector('textarea.v3-composer-input');
    await act(async () => {
      typeDraft(textarea, '@usr43 请处理');
    });
    await act(async () => {
      Simulate.keyDown(textarea, { key: 'Enter', shiftKey: false });
      await flushPromises();
    });

    expect(api.sendMessage).toHaveBeenCalledWith('grp_80', expect.objectContaining({ content: '@usr43 请处理', client_msg_id: expect.any(String) }), undefined);
  });

  it('filters bot names and inserts the display-name mention with Enter', async () => {
    api.getGroupInfo.mockResolvedValueOnce({
      group: { id: 80, name: 'Agent Room' },
      members: [
        { user_id: 42, display_name: 'Saturday', username: 'bot-saturday', is_bot: true },
        { user_id: 43, display_name: 'Wanyu', username: 'catsco-agent-worker1', is_bot: true },
      ],
    });

    await mountTopic(root, 'grp_80', { isGroup: true, groupId: 80 });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const textarea = container.querySelector('textarea.v3-composer-input');
    await act(async () => {
      typeDraft(textarea, '@wan');
    });
    expect(container.querySelectorAll('.oc-mention-item')).toHaveLength(1);

    await act(async () => {
      Simulate.keyDown(textarea, { key: 'Enter', shiftKey: false });
      await Promise.resolve();
    });

    expect(textarea.value).toBe('@Wanyu ');
    expect(container.querySelector('.oc-mention-picker')).toBeNull();
    expect(api.sendMessage).not.toHaveBeenCalled();

    await act(async () => {
      typeDraft(textarea, '@Wanyu 请处理');
    });
    await act(async () => {
      Simulate.keyDown(textarea, { key: 'Enter', shiftKey: false });
      await flushPromises();
    });

    expect(api.sendMessage).toHaveBeenCalledWith('grp_80', expect.objectContaining({ content: '@usr43 请处理', client_msg_id: expect.any(String) }), undefined, ['usr43']);
  });

  it('does not send structured mentions after typing against the picker token boundary', async () => {
    api.getGroupInfo.mockResolvedValueOnce({
      group: { id: 80, name: 'Agent Room' },
      members: [
        { user_id: 43, display_name: 'Wanyu', username: 'catsco-agent-worker1', is_bot: true },
      ],
    });

    await mountTopic(root, 'grp_80', { isGroup: true, groupId: 80 });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const textarea = container.querySelector('textarea.v3-composer-input');
    await act(async () => {
      typeDraft(textarea, '@wan');
    });
    await act(async () => {
      Simulate.keyDown(textarea, { key: 'Enter', shiftKey: false });
      await Promise.resolve();
    });
    expect(textarea.value).toBe('@Wanyu ');

    await act(async () => {
      typeDraft(textarea, '@Wanyux 请处理');
    });
    await act(async () => {
      Simulate.keyDown(textarea, { key: 'Enter', shiftKey: false });
      await flushPromises();
    });

    expect(api.sendMessage).toHaveBeenCalledWith('grp_80', expect.objectContaining({ content: '@Wanyux 请处理', client_msg_id: expect.any(String) }), undefined);
  });

  it('restores picker provenance and original text after a send failure', async () => {
    api.getGroupInfo.mockResolvedValueOnce({
      group: { id: 80, name: 'Agent Room' },
      members: [
        { user_id: 43, display_name: 'Wanyu', username: 'catsco-agent-worker1', is_bot: true },
      ],
    });
    api.sendMessage.mockRejectedValueOnce(new Error('send failed'));

    await mountTopic(root, 'grp_80', { isGroup: true, groupId: 80 });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const textarea = container.querySelector('textarea.v3-composer-input');
    await act(async () => {
      typeDraft(textarea, '@wan');
    });
    await act(async () => {
      Simulate.keyDown(textarea, { key: 'Enter', shiftKey: false });
      await Promise.resolve();
    });
    await act(async () => {
      typeDraft(textarea, '  @Wanyu ');
    });
    await act(async () => {
      typeDraft(textarea, '  @Wanyu 请处理  ');
    });

    await act(async () => {
      Simulate.keyDown(textarea, { key: 'Enter', shiftKey: false });
      await flushPromises();
    });

    expect(api.sendMessage).toHaveBeenNthCalledWith(1, 'grp_80', expect.objectContaining({ content: '@usr43 请处理', client_msg_id: expect.any(String) }), undefined, ['usr43']);
    expect(textarea.value).toBe('  @Wanyu 请处理  ');

    await act(async () => {
      Simulate.keyDown(textarea, { key: 'Enter', shiftKey: false });
      await flushPromises();
    });

    expect(api.sendMessage).toHaveBeenNthCalledWith(2, 'grp_80', expect.objectContaining({ content: '@usr43 请处理', client_msg_id: expect.any(String) }), undefined, ['usr43']);
  });

  it('drops structured mention provenance after the picker token is removed', async () => {
    api.getGroupInfo.mockResolvedValueOnce({
      group: { id: 80, name: 'Agent Room' },
      members: [
        { user_id: 43, display_name: 'Wanyu', username: 'catsco-agent-worker1', is_bot: true },
      ],
    });

    await mountTopic(root, 'grp_80', { isGroup: true, groupId: 80 });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const textarea = container.querySelector('textarea.v3-composer-input');
    await act(async () => {
      typeDraft(textarea, '@wan');
    });
    await act(async () => {
      Simulate.keyDown(textarea, { key: 'Enter', shiftKey: false });
      await Promise.resolve();
    });
    expect(textarea.value).toBe('@Wanyu ');

    await act(async () => {
      typeDraft(textarea, '请处理');
    });
    await act(async () => {
      typeDraft(textarea, '@Wanyu 请处理');
    });
    await act(async () => {
      Simulate.keyDown(textarea, { key: 'Enter', shiftKey: false });
      await flushPromises();
    });

    expect(api.sendMessage).toHaveBeenCalledWith('grp_80', expect.objectContaining({ content: '@Wanyu 请处理', client_msg_id: expect.any(String) }), undefined);
  });

  it('opens the bot picker from the group attachment menu and inserts at the cursor', async () => {
    api.getGroupInfo.mockResolvedValueOnce({
      group: { id: 80, name: 'Agent Room' },
      members: [
        { user_id: 42, display_name: 'Saturday', username: 'bot-saturday', is_bot: true },
      ],
    });

    await mountTopic(root, 'grp_80', { isGroup: true, groupId: 80 });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const textarea = container.querySelector('textarea.v3-composer-input');
    await act(async () => {
      typeDraft(textarea, '前后');
    });
    await act(async () => {
      textarea.setSelectionRange(1, 1);
      Simulate.click(container.querySelector('button[aria-label="添加文件或图片"]'));
    });
    const actions = [...container.querySelectorAll('.v3-attachment-menu.is-open button')];
    expect(actions.map(button => button.textContent)).toEqual([
      '上传文件或图片', '从工作台选择', '手机扫码上传', '@提及机器人',
    ]);
    await act(async () => {
      Simulate.click(container.querySelector('.v3-attachment-menu.is-open button[aria-label="@机器人"]'));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(textarea.value).toBe('前@后');
    const option = [...container.querySelectorAll('.oc-mention-item')]
      .find((item) => item.textContent.includes('Saturday'));
    expect(option).toBeTruthy();

    await act(async () => {
      Simulate.mouseDown(option);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(textarea.value).toBe('前@Saturday 后');
  });

  it('sends pending file annotation cards through the chat arrow and Enter while preserving the message draft', async () => {
    fileAnnotationSend.mockClear();
    api.getMessages.mockResolvedValueOnce({ messages: [{
      id: 30, from_uid: 2, content: 'diagram.png',
      content_blocks: [{ type: 'file', payload: { name: 'diagram.png', url: '/uploads/files/diagram.png',
        mime_type: 'image/png', annotation_source: { topic_id: 'p2p_1_2', message_id: 30, attachment_index: 0 } } }],
      created_at: '2026-06-12T00:00:00Z',
    }] });
    await mountTopic(root, 'p2p_1_2');
    await act(async () => Simulate.click(container.querySelector('.mock-open-preview')));
    const input = container.querySelector('.v3-composer textarea');
    await act(async () => typeDraft(input, '原聊天草稿'));
    await act(async () => Simulate.click(container.querySelector('.mock-add-file-annotation')));
    const tray = container.querySelector('.v3-composer-context .v3-file-annotation-cards');
    const cards = tray.querySelectorAll('.v3-file-annotation-card');
    expect(cards).toHaveLength(2);
    expect(cards[0].textContent).toContain('把这里的蓝色换浅一点');
    expect(cards[1].textContent).toContain('把标题往上移');
    expect(container.querySelector('.v3-gateway-annotation-notice').textContent).toContain('2 条批注将合并为一条消息发送。');
    expect(container.querySelector('.v3-gateway-annotation-notice').textContent).not.toContain('共同要求');
    expect(tray.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await act(async () => {
      cards[0].querySelector('[aria-label="编辑批注 1"]').click();
      cards[1].querySelector('[aria-label="删除批注 2"]').click();
    });
    expect(fileAnnotationCardEdit).toHaveBeenLastCalledWith('first');
    expect(fileAnnotationCardRemove).toHaveBeenLastCalledWith('second');
    const send = container.querySelector('.v3-send[aria-label="发送 2 条批注"]');
    expect(send.disabled).toBe(false);
    expect(input.value).toBe('');
    await act(async () => send.click());
    expect(fileAnnotationSend).toHaveBeenCalledTimes(1);
    expect(fileAnnotationSend).toHaveBeenCalledWith('');
    await act(async () => typeDraft(input, '只做预览'));
    await act(async () => Simulate.keyDown(input, { key: 'Enter' }));
    expect(fileAnnotationSend).toHaveBeenCalledTimes(2);
    expect(fileAnnotationSend).toHaveBeenLastCalledWith('只做预览');
    expect(input.value).toBe('只做预览');
    feedbackConfirm.mockResolvedValueOnce(false);
    await act(async () => Simulate.click(container.querySelector('.mock-close-preview')));
    expect(feedbackConfirm).toHaveBeenCalledWith(expect.objectContaining({ title: '放弃未发送的批注？' }));
    expect(container.querySelectorAll('.v3-file-annotation-card')).toHaveLength(2);
    await act(async () => Simulate.click(container.querySelector('.mock-close-preview')));
    expect(container.querySelector('.v3-file-annotation-cards')).toBeNull();
    expect(input.value).toBe('原聊天草稿');
  });

  it('keeps the mounted preview and live composer when expanding and sends from the context view', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
    api.getMessages.mockResolvedValueOnce({ messages: [{
      id: 30, from_uid: 2, content: 'report.html',
      content_blocks: [{ type: 'file', payload: { name: 'report.html', url: '/uploads/files/report.html', mime_type: 'text/html' } }],
      created_at: '2026-06-12T00:00:00Z',
    }] });
    await mountTopic(root, 'p2p_1_2');
    await act(async () => Simulate.click(container.querySelector('.mock-open-preview')));
    const preview = container.querySelector('.mock-file-preview');
    const textarea = container.querySelector('textarea');
    const timeline = container.querySelector('.v3-timeline');
    timeline.scrollTop = 123;
    await act(async () => {
      typeDraft(textarea, '继续分析这份报告');
      Simulate.click(container.querySelector('[aria-label="全屏查看应用"]'));
    });
    const workspace = container.querySelector('.v3-message-workspace');
    expect(workspace.className).toContain('cc-app-focus');
    expect(container.querySelector('textarea')).toBe(textarea);
    expect(textarea.value).toBe('继续分析这份报告');
    expect(container.querySelector('.mock-file-preview')).toBe(preview);
    await act(async () => Simulate.click(container.querySelector('[aria-label="最小化输入栏"]')));
    expect(workspace.className).toContain('cc-app-composer-minimized');
    expect(container.querySelector('textarea')).toBe(textarea);
    expect(textarea.value).toBe('继续分析这份报告');
    await act(async () => Simulate.click(container.querySelector('[aria-label="展开输入栏"]')));
    expect(workspace.className).not.toContain('cc-app-composer-minimized');
    expect(container.querySelector('textarea')).toBe(textarea);
    expect(textarea.value).toBe('继续分析这份报告');
    await act(async () => Simulate.doubleClick(textarea));
    expect(workspace.className).toContain('cc-app-context-open');
    expect(container.querySelector('[aria-label="对话上下文"]')).toBe(timeline);
    expect(timeline.querySelector('[data-message-id="30"]').getAttribute('data-message-content')).toBe('report.html');
    await act(async () => Simulate.click(container.querySelector('.v3-send')));
    await vi.waitFor(() => expect(api.sendMessage).toHaveBeenCalledWith('p2p_1_2', expect.objectContaining({ content: '继续分析这份报告', client_msg_id: expect.any(String) }), undefined));
    expect(textarea.value).toBe('');
    expect(workspace.className).toContain('cc-app-focus');
    expect(container.querySelector('.mock-file-preview')).toBe(preview);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(workspace.className).not.toContain('cc-app-context-open');
    expect(workspace.className).toContain('cc-app-focus');
    await act(async () => Simulate.keyDown(textarea, { key: 'ArrowUp', altKey: true }));
    expect(workspace.className).toContain('cc-app-context-open');
    await act(async () => Simulate.click(container.querySelector('[aria-label="还原应用视图"]')));
    expect(workspace.className).not.toContain('cc-app-focus');
    expect(timeline.scrollTop).toBe(123);
    expect(container.querySelector('.mock-file-preview')).toBe(preview);
  });

  it.each(['mouse', 'touch', 'pen'])('places the app composer freely with %s and snaps near edges', async (pointerType) => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 2800 });
    api.getMessages.mockResolvedValueOnce({ messages: [{
      id: 30, from_uid: 2, content: 'report.html',
      content_blocks: [{ type: 'file', payload: { name: 'report.html', url: '/uploads/files/report.html', mime_type: 'text/html' } }],
      created_at: '2026-06-12T00:00:00Z',
    }] });
    await mountTopic(root, 'p2p_1_2');
    await act(async () => Simulate.click(container.querySelector('.mock-open-preview')));
    await act(async () => Simulate.click(container.querySelector('[aria-label="全屏查看应用"]')));
    const workspace = container.querySelector('.v3-message-workspace');
    const dock = workspace.querySelector('.v3-chat-column');
    const toolbar = workspace.querySelector('.cc-app-composer-toolbar');
    const workspaceWidth = 2600;
    const workspaceHeight = 500;
    const dockWidth = 520;
    const dockHeight = 90;
    const middle = (workspaceWidth - dockWidth) / 2;
    vi.spyOn(workspace, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: workspaceWidth, bottom: workspaceHeight,
      width: workspaceWidth, height: workspaceHeight,
    });
    const dockRect = vi.spyOn(dock, 'getBoundingClientRect');
    await act(async () => Simulate.keyDown(toolbar, { key: 'ArrowLeft' }));
    expect(dock.dataset.composerPosition).toBe('bottom-center');

    const dispatchPointer = (target, type, y, x) => target.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 1, pointerType, isPrimary: true, button: 0,
      clientX: x, clientY: y,
    }));
    const right = workspaceWidth - dockWidth - 20;
    const dragDock = async (left, top, nextLeft, nextTop, end = 'pointerup') => {
      dockRect.mockReturnValue({
        left, top, right: left + dockWidth, bottom: top + dockHeight,
        width: dockWidth, height: dockHeight,
      });
      await act(async () => {
        dispatchPointer(toolbar, 'pointerdown', top + 15, left + 120);
        dispatchPointer(document, 'pointermove', nextTop + 15, nextLeft + 120);
        dispatchPointer(document, end, nextTop + 15, nextLeft + 120);
      });
    };
    for (const [left, top, nextLeft, nextTop, anchor, freeLeft, freeTop] of [
      [middle, 390, middle, 32, 'top-free', middle, null],
      [middle, 20, 660, 173, 'free-free', 660, 173],
      [660, 173, right - 19, 281, 'free-free', right - 19, 281],
      [right - 19, 281, right - 12, 281, 'free-right', null, 281],
      [right, 281, 32, 281, 'free-left', null, 281],
      [20, 281, 20, 114, 'free-left', null, 114],
      [20, 114, 900, 378, 'bottom-free', 900, null],
    ]) {
      await dragDock(left, top, nextLeft, nextTop);
      expect(dock.dataset.composerPosition).toBe(anchor);
      expect(dock.style.getPropertyValue('--cc-app-dock-free-left')).toBe(freeLeft === null ? '' : `${freeLeft}px`);
      expect(dock.style.getPropertyValue('--cc-app-dock-free-top')).toBe(freeTop === null ? '' : `${freeTop}px`);
    }
    await dragDock(900, 390, 20, 225, 'pointercancel');
    expect(dock.dataset.composerPosition).toBe('bottom-free');
    await act(async () => Simulate.keyDown(toolbar, { key: 'ArrowUp' }));
    expect(dock.dataset.composerPosition).toBe('top-free');
    expect(dock.style.getPropertyValue('--cc-app-dock-free-left')).toBe('900px');
    await act(async () => Simulate.keyDown(toolbar, { key: 'ArrowRight' }));
    expect(dock.dataset.composerPosition).toBe('top-right');
  });

  it('reopens a loaded file on return unless it was explicitly closed', async () => {
    const topic = 'p2p_1_2';
    const payload = { name: 'report.txt', url: '/uploads/files/report.txt',
      annotation_source: { topic_id: topic, message_id: 30, attachment_index: 0 } };
    api.getMessages.mockResolvedValue({ messages: [{ id: 30, topic_id: topic, from_uid: 2, content: 'report.txt',
      content_blocks: [{ type: 'file', payload }], created_at: '2026-06-12T00:00:00Z' }] });
    await mountTopic(root, topic);
    await act(async () => Simulate.click(container.querySelector('.mock-open-preview')));
    const close = () => container.querySelector('.mock-close-preview');
    await mountTopic(root, 'p2p_1_3');
    expect(close()).toBeNull();
    await mountTopic(root, topic);
    expect(close()).toBeTruthy();
    await act(async () => Simulate.click(close()));
    await mountTopic(root, 'p2p_1_3');
    await mountTopic(root, topic);
    expect(close()).toBeNull();
  });

  it('clears workspace expansion when the preview closes or the topic changes', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
    api.getMessages.mockResolvedValue({ messages: [{
      id: 30, from_uid: 2, content: 'report.html',
      content_blocks: [{ type: 'file', payload: { name: 'report.html', url: '/uploads/files/report.html' } }],
      created_at: '2026-06-12T00:00:00Z',
    }] });
    await mountTopic(root, 'p2p_1_2');
    await act(async () => Simulate.click(container.querySelector('.mock-open-preview')));
    await act(async () => Simulate.click(container.querySelector('[aria-label="全屏查看应用"]')));
    await act(async () => Simulate.click(container.querySelector('.mock-close-preview')));
    expect(container.querySelector('.v3-message-workspace').className).not.toContain('cc-app-focus');
    await act(async () => Simulate.click(container.querySelector('.mock-open-preview')));
    await act(async () => Simulate.click(container.querySelector('[aria-label="全屏查看应用"]')));
    await mountTopic(root, 'p2p_1_3');
    expect(container.querySelector('.v3-message-workspace').className).not.toContain('cc-app-focus');
  });

  it('lets the file preview panel width be adjusted and persisted', async () => {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 1440,
    });
    api.getMessages.mockResolvedValueOnce({
      messages: [{
        id: 30,
        from_uid: 2,
        content: '[文件] report.html',
        content_blocks: [{
          type: 'file',
          payload: {
            name: 'report.html',
            url: '/uploads/files/report.html',
            mime_type: 'text/html',
          },
        }],
        created_at: '2026-06-12T00:00:00Z',
      }],
    });

    await mountTopic(root, 'p2p_1_2', {
      topBar: <header className="mock-top-bar">Conversation actions</header>,
    });

    await act(async () => {
      Simulate.click(container.querySelector('.mock-open-preview'));
      await Promise.resolve();
    });

    const workspace = container.querySelector('.v3-message-workspace');
    const chatColumn = container.querySelector('.v3-chat-column');
    const handle = container.querySelector('.v3-preview-resize-handle');
    const preview = container.querySelector('.mock-file-preview');
    expect(workspace.className).toContain('has-preview');
    expect(chatColumn.querySelector(':scope > .mock-top-bar')).not.toBeNull();
    expect(workspace.querySelector(':scope > .mock-top-bar')).toBeNull();
    expect(preview.getAttribute('data-background-class')).toContain('v3-chat-column');
    expect(handle).not.toBeNull();

    await act(async () => {
      Simulate.pointerDown(handle, { clientX: 900, pointerId: 1, button: 0 });
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 780, pointerId: 1 }));
      window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1 }));
      await Promise.resolve();
    });

    expect(workspace.style.getPropertyValue('--v3-file-preview-width')).toBe('760px');
    expect(localStorage.getItem('cc_file_preview_width_v1')).toBe('760');
  });

  it('opens cloud artifact management in the preview area and previews a selected artifact there', async () => {
    const artifact = {
      id: 'lesson-game',
      title: '课堂小游戏',
      kind: 'html',
      url: 'https://artifacts.example.test/by-agent/440/lesson-game/latest/',
      status: 'active',
      publish_version: 2,
      can_delete: true,
    };
    api.getCloudArtifacts.mockResolvedValue({ artifacts: [artifact] });

    await mountTopic(root, 'p2p_1_440', {
      cloudArtifactsRequest: { agentUid: 440, requestId: 1 },
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const workspace = container.querySelector('.v3-message-workspace');
    expect(workspace.className).toContain('has-preview');
    expect(container.querySelector('.cloud-artifacts-panel')).not.toBeNull();
    expect(api.getTopicFiles).toHaveBeenCalledWith('p2p_1_440', {
      beforeId: 0,
      limit: 40,
    });
    expect(api.getAgentFiles).not.toHaveBeenCalled();

    await act(async () => {
      Simulate.click(legacyAppsButton(container));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(api.getCloudArtifacts).toHaveBeenCalledWith(440, 'active');

    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="预览 课堂小游戏"]'));
      await Promise.resolve();
    });

    expect(container.querySelector('.cloud-artifacts-panel')).toBeNull();
    const preview = container.querySelector('.mock-file-preview');
    expect(preview?.textContent).toContain('课堂小游戏');
    expect(preview?.getAttribute('data-url')).toBe(artifact.url);
  });

  it('consumes a cloud artifacts request after opening it once', async () => {
    const onRequestConsumed = vi.fn();
    let switchTopic;
    function TopicHarness() {
      const [currentTopic, setCurrentTopic] = React.useState('p2p_1_440');
      const [request, setRequest] = React.useState({
        agentUid: 440,
        requestId: 1,
        topicId: 'p2p_1_440',
      });
      switchTopic = setCurrentTopic;
      const consumeRequest = React.useCallback((requestId) => {
        onRequestConsumed(requestId);
        setRequest((current) => (
          current?.requestId === requestId ? null : current
        ));
      }, []);

      return (
        <MessagesView
          topic={currentTopic}
          topicName={currentTopic}
          user={user}
          isGroup={false}
          groupId={null}
          topicAvatarUrl=""
          onTopicUpdated={vi.fn()}
          cloudArtifactsRequest={request}
          onCloudArtifactsRequestConsumed={consumeRequest}
        />
      );
    }

    await act(async () => {
      root.render(<TopicHarness />);
      await flushPromises();
    });

    expect(container.querySelector('.cloud-artifacts-panel')).not.toBeNull();
    expect(onRequestConsumed).toHaveBeenCalledTimes(1);
    expect(onRequestConsumed).toHaveBeenCalledWith(1);

    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="关闭侧栏"]'));
      await flushPromises();
    });
    expect(container.querySelector('.cloud-artifacts-panel')).toBeNull();

    await act(async () => {
      switchTopic('p2p_1_2');
      await flushPromises();
    });
    expect(container.querySelector('.cloud-artifacts-panel')).toBeNull();

    await act(async () => {
      switchTopic('p2p_1_440');
      await flushPromises();
    });

    expect(container.querySelector('.cloud-artifacts-panel')).toBeNull();
    expect(onRequestConsumed).toHaveBeenCalledTimes(1);
  });

  it('refreshes the visible exact Artifact once when its published version increases', async () => {
    vi.useFakeTimers();
    const versionTwo = {
      id: 'lesson-game',
      title: '课堂小游戏',
      kind: 'html',
      url: 'https://artifacts.example.test/by-agent/440/lesson-game/latest/',
      status: 'active',
      publish_version: 2,
      can_delete: true,
    };
    let currentArtifact = versionTwo;
    api.getCloudArtifacts.mockImplementation(async () => ({ artifacts: [currentArtifact] }));
    api.getAgents.mockResolvedValue({
      agents: [{
        uid: 440,
        username: 'artifact-agent',
        display_name: 'Artifact Agent',
        is_bot: true,
        cloud_artifacts_enabled: true,
      }],
    });
    await mountTopic(root, 'p2p_1_440', {
      cloudArtifactsRequest: { agentUid: 440, requestId: 1 },
    });
    await act(async () => {
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(legacyAppsButton(container));
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="预览 课堂小游戏"]'));
      await flushPromises();
    });

    expect(container.querySelector('.mock-file-preview')?.getAttribute('data-url')).toBe(versionTwo.url);
    currentArtifact = { ...versionTwo, publish_version: 3 };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ARTIFACT_REGISTRY_POLL_MS_FOR_TEST);
      await flushPromises();
    });

    const refreshedURL = 'https://artifacts.example.test/by-agent/440/lesson-game/v3/';
    expect(container.querySelector('.mock-file-preview')?.getAttribute('data-url')).toBe(versionTwo.url);
    expect(container.querySelector('.mock-file-preview')?.getAttribute('data-pending-url')).toBe(refreshedURL);
    expect(artifactRefreshPreviewObserved).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(ARTIFACT_REGISTRY_POLL_MS_FOR_TEST * 2);
      await flushPromises();
    });
    expect(container.querySelector('.mock-file-preview')?.getAttribute('data-url')).toBe(versionTwo.url);
    expect(artifactRefreshPreviewObserved).toHaveBeenCalledTimes(1);

    await act(async () => {
      Simulate.click(container.querySelector('.mock-ready-artifact-refresh'));
      await flushPromises();
    });
    expect(container.querySelector('.mock-file-preview')?.getAttribute('data-url')).toBe(refreshedURL);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(ARTIFACT_REGISTRY_POLL_MS_FOR_TEST * 2);
      await flushPromises();
    });
    expect(artifactRefreshPreviewObserved).toHaveBeenCalledTimes(1);
    await act(async () => {
      Simulate.click(container.querySelector('.mock-close-preview'));
      await flushPromises();
    });
    const callsAfterClose = api.getCloudArtifacts.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ARTIFACT_REGISTRY_POLL_MS_FOR_TEST * 2);
      await flushPromises();
    });
    expect(api.getCloudArtifacts).toHaveBeenCalledTimes(callsAfterClose);
    vi.useRealTimers();
  });

  it('waits to switch a verified Artifact update while the current page reports unsaved state', async () => {
    vi.useFakeTimers();
    const origin = 'https://artifacts.example.test';
    let dirty = true;
    let contextRequests = 0;
    const frameWindow = {
      postMessage(message, targetOrigin) {
        contextRequests += 1;
        expect(targetOrigin).toBe(origin);
        const event = new Event('message');
        Object.defineProperties(event, {
          source: { value: frameWindow },
          origin: { value: origin },
          data: {
            value: {
              type: 'catsco.artifact.context.response.v1',
              request_id: message.request_id,
              context: {
                contract_version: 'catsco.artifact-page-context.v1',
                observed_at: '2026-08-21T10:00:00Z',
                dirty,
                artifact_version: 2,
              },
            },
          },
        });
        window.dispatchEvent(event);
      },
    };
    const versionTwo = {
      id: 'lesson-game',
      agent_uid: '440',
      title: '课堂小游戏',
      kind: 'html',
      url: `${origin}/by-agent/440/lesson-game/latest/`,
      status: 'active',
      publish_version: 2,
      can_delete: true,
      artifact_frame_binding: {
        frame: { contentWindow: frameWindow },
        artifactId: 'lesson-game',
        agentUid: 440,
        url: `${origin}/by-agent/440/lesson-game/latest/`,
      },
    };
    let currentArtifact = versionTwo;
    api.getCloudArtifacts.mockImplementation(async () => ({ artifacts: [currentArtifact] }));
    api.getAgents.mockResolvedValue({
      agents: [{
        uid: 440,
        username: 'artifact-agent',
        display_name: 'Artifact Agent',
        is_bot: true,
        cloud_artifacts_enabled: true,
      }],
    });

    await mountTopic(root, 'p2p_1_440', {
      cloudArtifactsRequest: { agentUid: 440, requestId: 1 },
    });
    await act(async () => {
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(legacyAppsButton(container));
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="预览 课堂小游戏"]'));
      await flushPromises();
    });

    currentArtifact = { ...versionTwo, publish_version: 3 };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ARTIFACT_REGISTRY_POLL_MS_FOR_TEST);
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('.mock-ready-artifact-refresh'));
      await flushPromises();
    });
    expect(container.querySelector('.mock-file-preview')?.getAttribute('data-url')).toBe(versionTwo.url);
    expect(container.querySelector('.mock-file-preview')?.getAttribute('data-pending-url')).toBe(
      'https://artifacts.example.test/by-agent/440/lesson-game/v3/',
    );
    expect(artifactRefreshPreviewObserved).toHaveBeenCalledTimes(1);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ARTIFACT_REGISTRY_POLL_MS_FOR_TEST);
        await flushPromises();
      });
    }
    expect(container.querySelector('.mock-file-preview')?.getAttribute('data-url')).toBe(versionTwo.url);
    expect(container.querySelector('.mock-file-preview')?.getAttribute('data-pending-url')).toBe(
      'https://artifacts.example.test/by-agent/440/lesson-game/v3/',
    );
    expect(artifactRefreshPreviewObserved).toHaveBeenCalledTimes(1);
    expect(contextRequests).toBeGreaterThanOrEqual(3);

    dirty = false;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ARTIFACT_REGISTRY_POLL_MS_FOR_TEST);
      await flushPromises();
    });
    expect(container.querySelector('.mock-file-preview')?.getAttribute('data-url')).toBe(
      'https://artifacts.example.test/by-agent/440/lesson-game/v3/',
    );
    expect(container.querySelector('.mock-file-preview')?.getAttribute('data-pending-url')).toBe('');
    expect(artifactRefreshPreviewObserved).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('keeps one verified Artifact candidate pending while the current page context is unavailable', async () => {
    vi.useFakeTimers();
    const origin = 'https://artifacts.example.test';
    let contextAvailable = false;
    const frameWindow = {
      postMessage(message, targetOrigin) {
        expect(targetOrigin).toBe(origin);
        if (!contextAvailable) return;
        const event = new Event('message');
        Object.defineProperties(event, {
          source: { value: frameWindow },
          origin: { value: origin },
          data: {
            value: {
              type: 'catsco.artifact.context.response.v1',
              request_id: message.request_id,
              context: {
                contract_version: 'catsco.artifact-page-context.v1',
                observed_at: '2026-08-21T10:00:00Z',
                dirty: false,
                artifact_version: 2,
              },
            },
          },
        });
        window.dispatchEvent(event);
      },
    };
    const versionTwo = {
      id: 'lesson-game',
      agent_uid: '440',
      title: '课堂小游戏',
      kind: 'html',
      url: `${origin}/by-agent/440/lesson-game/latest/`,
      status: 'active',
      publish_version: 2,
      can_delete: true,
      artifact_frame_binding: {
        frame: { contentWindow: frameWindow },
        artifactId: 'lesson-game',
        agentUid: 440,
        url: `${origin}/by-agent/440/lesson-game/latest/`,
      },
    };
    let currentArtifact = versionTwo;
    api.getCloudArtifacts.mockImplementation(async () => ({ artifacts: [currentArtifact] }));
    api.getAgents.mockResolvedValue({
      agents: [{
        uid: 440,
        username: 'artifact-agent',
        display_name: 'Artifact Agent',
        is_bot: true,
        cloud_artifacts_enabled: true,
      }],
    });

    await mountTopic(root, 'p2p_1_440', {
      cloudArtifactsRequest: { agentUid: 440, requestId: 1 },
    });
    await act(async () => {
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(legacyAppsButton(container));
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="预览 课堂小游戏"]'));
      await flushPromises();
    });

    currentArtifact = { ...versionTwo, publish_version: 3 };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ARTIFACT_REGISTRY_POLL_MS_FOR_TEST);
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('.mock-ready-artifact-refresh'));
      await vi.advanceTimersByTimeAsync(300);
      await flushPromises();
    });
    expect(container.querySelector('.mock-file-preview')?.getAttribute('data-url')).toBe(versionTwo.url);
    expect(container.querySelector('.mock-file-preview')?.getAttribute('data-pending-url')).toBe(
      'https://artifacts.example.test/by-agent/440/lesson-game/v3/',
    );
    expect(artifactRefreshPreviewObserved).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(ARTIFACT_REGISTRY_POLL_MS_FOR_TEST + 300);
      await flushPromises();
    });
    expect(container.querySelector('.mock-file-preview')?.getAttribute('data-url')).toBe(versionTwo.url);
    expect(artifactRefreshPreviewObserved).toHaveBeenCalledTimes(1);

    contextAvailable = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ARTIFACT_REGISTRY_POLL_MS_FOR_TEST);
      await flushPromises();
    });
    expect(container.querySelector('.mock-file-preview')?.getAttribute('data-url')).toBe(
      'https://artifacts.example.test/by-agent/440/lesson-game/v3/',
    );
    expect(container.querySelector('.mock-file-preview')?.getAttribute('data-pending-url')).toBe('');
    expect(artifactRefreshPreviewObserved).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('switches a verified Artifact update when a valid legacy page context omits dirty', async () => {
    vi.useFakeTimers();
    const origin = 'https://artifacts.example.test';
    const frameWindow = {
      postMessage(message, targetOrigin) {
        expect(targetOrigin).toBe(origin);
        const event = new Event('message');
        Object.defineProperties(event, {
          source: { value: frameWindow },
          origin: { value: origin },
          data: {
            value: {
              type: 'catsco.artifact.context.response.v1',
              request_id: message.request_id,
              context: {
                contract_version: 'catsco.artifact-page-context.v1',
                observed_at: '2026-08-21T10:00:00Z',
                artifact_version: 2,
              },
            },
          },
        });
        window.dispatchEvent(event);
      },
    };
    const versionTwo = {
      id: 'lesson-game',
      agent_uid: '440',
      title: '课堂小游戏',
      kind: 'html',
      url: `${origin}/by-agent/440/lesson-game/latest/`,
      status: 'active',
      publish_version: 2,
      can_delete: true,
      artifact_frame_binding: {
        frame: { contentWindow: frameWindow },
        artifactId: 'lesson-game',
        agentUid: 440,
        url: `${origin}/by-agent/440/lesson-game/latest/`,
      },
    };
    let currentArtifact = versionTwo;
    api.getCloudArtifacts.mockImplementation(async () => ({ artifacts: [currentArtifact] }));
    api.getAgents.mockResolvedValue({
      agents: [{
        uid: 440,
        username: 'artifact-agent',
        display_name: 'Artifact Agent',
        is_bot: true,
        cloud_artifacts_enabled: true,
      }],
    });

    await mountTopic(root, 'p2p_1_440', {
      cloudArtifactsRequest: { agentUid: 440, requestId: 1 },
    });
    await act(async () => {
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(legacyAppsButton(container));
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="预览 课堂小游戏"]'));
      await flushPromises();
    });

    currentArtifact = { ...versionTwo, publish_version: 3 };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ARTIFACT_REGISTRY_POLL_MS_FOR_TEST);
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('.mock-ready-artifact-refresh'));
      await flushPromises();
    });
    expect(container.querySelector('.mock-file-preview')?.getAttribute('data-url')).toBe(
      'https://artifacts.example.test/by-agent/440/lesson-game/v3/',
    );
    expect(container.querySelector('.mock-file-preview')?.getAttribute('data-pending-url')).toBe('');
    vi.useRealTimers();
  });

  it('keeps the current Artifact visible after a failed candidate load and retries on the next poll', async () => {
    vi.useFakeTimers();
    const versionTwo = {
      id: 'lesson-game',
      title: '课堂小游戏',
      kind: 'html',
      url: 'https://artifacts.example.test/by-agent/440/lesson-game/latest/',
      status: 'active',
      publish_version: 2,
      can_delete: true,
    };
    let currentArtifact = versionTwo;
    api.getCloudArtifacts.mockImplementation(async () => ({ artifacts: [currentArtifact] }));
    api.getAgents.mockResolvedValue({
      agents: [{
        uid: 440,
        username: 'artifact-agent',
        display_name: 'Artifact Agent',
        is_bot: true,
        cloud_artifacts_enabled: true,
      }],
    });
    await mountTopic(root, 'p2p_1_440', {
      cloudArtifactsRequest: { agentUid: 440, requestId: 1 },
    });
    await act(async () => {
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(legacyAppsButton(container));
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="预览 课堂小游戏"]'));
      await flushPromises();
    });

    currentArtifact = { ...versionTwo, publish_version: 3 };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ARTIFACT_REGISTRY_POLL_MS_FOR_TEST);
      await flushPromises();
    });
    expect(container.querySelector('.mock-file-preview')?.getAttribute('data-url')).toBe(versionTwo.url);
    expect(container.querySelector('.mock-file-preview')?.getAttribute('data-pending-url')).toBe(
      'https://artifacts.example.test/by-agent/440/lesson-game/v3/',
    );
    expect(artifactRefreshPreviewObserved).toHaveBeenCalledTimes(1);

    await act(async () => {
      Simulate.click(container.querySelector('.mock-fail-artifact-refresh'));
      await flushPromises();
    });
    expect(container.querySelector('.mock-file-preview')?.getAttribute('data-url')).toBe(versionTwo.url);
    expect(container.querySelector('.mock-file-preview')?.getAttribute('data-pending-url')).toBe('');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(ARTIFACT_REGISTRY_POLL_MS_FOR_TEST);
      await flushPromises();
    });
    expect(artifactRefreshPreviewObserved).toHaveBeenCalledTimes(2);
    await act(async () => {
      Simulate.click(container.querySelector('.mock-ready-artifact-refresh'));
      await flushPromises();
    });
    expect(container.querySelector('.mock-file-preview')?.getAttribute('data-url')).toBe(
      'https://artifacts.example.test/by-agent/440/lesson-game/v3/',
    );
    vi.useRealTimers();
  });

  it('aborts an in-flight Artifact registry request when the preview closes', async () => {
    vi.useFakeTimers();
    const artifact = {
      id: 'lesson-game',
      agent_uid: '440',
      title: '课堂小游戏',
      kind: 'html',
      url: 'https://artifacts.example.test/by-agent/440/lesson-game/latest/',
      status: 'active',
      publish_version: 2,
      can_delete: true,
    };
    let holdPollingRequest = false;
    const pollingSignals = [];
    const aborted = vi.fn();
    api.getCloudArtifacts.mockImplementation((_agentUID, _status, options) => {
      if (!holdPollingRequest || !options?.signal) return Promise.resolve({ artifacts: [artifact] });
      pollingSignals.push(options.signal);
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => {
          aborted();
          const error = new Error('aborted');
          error.code = 'REQUEST_ABORTED';
          reject(error);
        }, { once: true });
      });
    });
    api.getAgents.mockResolvedValue({
      agents: [{
        uid: 440,
        username: 'artifact-agent',
        display_name: 'Artifact Agent',
        is_bot: true,
        cloud_artifacts_enabled: true,
      }],
    });

    await mountTopic(root, 'p2p_1_440', {
      cloudArtifactsRequest: { agentUid: 440, requestId: 1 },
    });
    await act(async () => {
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(legacyAppsButton(container));
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="预览 课堂小游戏"]'));
      await flushPromises();
    });

    holdPollingRequest = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ARTIFACT_REGISTRY_POLL_MS_FOR_TEST);
      await flushPromises();
    });
    const inFlightPollingSignal = pollingSignals[0];
    expect(inFlightPollingSignal).toBeInstanceOf(AbortSignal);
    expect(inFlightPollingSignal.aborted).toBe(false);

    await act(async () => {
      Simulate.click(container.querySelector('.mock-close-preview'));
      await flushPromises();
    });
    expect(inFlightPollingSignal.aborted).toBe(true);
    expect(aborted).toHaveBeenCalledTimes(1);
  });

  it('does not cross-refresh an open Artifact after the same topic changes Agent', async () => {
    const agentAArtifact = {
      id: 'lesson-game',
      agent_uid: '440',
      title: 'Agent A game',
      kind: 'html',
      url: 'https://artifacts.example.test/by-agent/440/lesson-game/latest/',
      status: 'active',
      publish_version: 2,
    };
    const agentBArtifact = {
      ...agentAArtifact,
      agent_uid: '441',
      title: 'Agent B game',
      url: 'https://artifacts.example.test/by-agent/441/lesson-game/latest/',
      publish_version: 3,
    };
    api.getAgents.mockResolvedValue({
      agents: [
        { uid: 440, display_name: 'Agent A', is_bot: true, cloud_artifacts_enabled: true },
        { uid: 441, display_name: 'Agent B', is_bot: true, cloud_artifacts_enabled: true },
      ],
    });
    api.getGroupInfo
      .mockResolvedValueOnce({
        group: { id: 90, name: 'Artifact task', is_agent_task: true },
        members: [
          { user_id: 1, display_name: 'Me', is_bot: false },
          { user_id: 440, display_name: 'Agent A', is_bot: true },
        ],
      })
      .mockResolvedValueOnce({
        group: { id: 90, name: 'Artifact task', is_agent_task: true },
        members: [
          { user_id: 1, display_name: 'Me', is_bot: false },
          { user_id: 441, display_name: 'Agent B', is_bot: true },
        ],
      });
    api.getCloudArtifacts.mockImplementation((agentUID) => Promise.resolve({
      artifacts: [Number(agentUID) === 441 ? agentBArtifact : agentAArtifact],
    }));

    await mountTopic(root, 'grp_90', {
      isGroup: true,
      groupId: 90,
      cloudArtifactsRequest: { agentUid: 440, requestId: 1 },
    });
    await act(async () => {
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(legacyAppsButton(container));
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="预览 Agent A game"]'));
      await flushPromises();
    });
    expect(container.querySelector('.mock-file-preview')?.getAttribute('data-url')).toBe(agentAArtifact.url);

    await act(async () => {
      wsHandler({ pres: { topic: 'grp_90', what: 'members_invited' } });
      await flushPromises();
    });

    expect(api.getCloudArtifacts).toHaveBeenCalledWith(441, 'active', {
      signal: expect.any(AbortSignal),
    });
    expect(container.querySelector('.mock-file-preview')?.getAttribute('data-url')).toBe(agentAArtifact.url);
    expect(container.querySelector('.mock-file-preview')?.getAttribute('data-pending-url')).toBe('');
  });

  it('samples the loaded Gateway sidebar at send time, including after attachment preparation', async () => {
    const topic = 'p2p_1_440';
    const origin = new URL(promoGatewayApp.url).origin;
    const openRef = `aob_${'g'.repeat(43)}`;
    const binding = { contract_version: 'catsco.artifact-open-binding.v1', open_ref: openRef,
      topic_id: topic, agent_uid: 440, app_id: promoGatewayApp.id, app_origin: origin,
      expires_at: '2099-01-01T00:00:00Z' };
    api.getAgents.mockResolvedValue({ agents: [{ uid: 440, is_bot: true, cloud_artifacts_enabled: false }] });
    api.getCloudArtifacts.mockResolvedValue({ artifacts: [] });
    api.listArtifactApps.mockResolvedValue({ apps: [promoGatewayApp] });
    api.requestArtifactLaunch.mockResolvedValue({ launch_url: `${origin}/_launch/sidebar`, open_binding: binding });
    const composerDraftStore = createComposerDraftStore();
    await mountTopic(root, topic, {
      composerDraftStore,
      cloudArtifactsRequest: { agentUid: 440, requestId: 1, initialTab: 'gateway' },
    });
    await act(async () => { await flushPromises(); });
    await act(async () => {
      Simulate.click(container.querySelector('.cloud-artifact-main'));
      await flushPromises();
    });
    await act(async () => { Simulate.load(activeGatewayFrame(container)); });
    await act(async () => { typeDraft(container.querySelector('textarea.v3-composer-input'), 'First send'); });
    await act(async () => { Simulate.click(container.querySelector('button[aria-label="发送"]')); });
    expect(api.createArtifactContextSnapshot).not.toHaveBeenCalled();
    expect(api.sendMessage).toHaveBeenCalledWith(topic, {
      type: 'text', content: 'First send', metadata: { artifact_sidebar_open_ref: openRef },
      client_msg_id: expect.any(String),
    }, undefined);
    await act(async () => { typeDraft(container.querySelector('textarea.v3-composer-input'), 'Second send'); });
    const resolvePoll = await deferPhoneUploadPoll(composerDraftStore, topic);
    await act(async () => { Simulate.click(container.querySelector('button[aria-label="发送"]')); });
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="返回应用列表"]'));
      await flushPromises();
    });
    expect(activeGatewayFrame(container)).toBeFalsy();
    expect(api.revokeArtifactOpenBinding).toHaveBeenCalledWith(openRef);
    await act(async () => {
      resolvePoll({ session_id: 'abc123', files: [] });
      await flushPromises();
    });
    expect(api.createArtifactContextSnapshot).not.toHaveBeenCalled();
    expect(api.sendMessage).toHaveBeenCalledTimes(2);
    expect(api.sendMessage).toHaveBeenLastCalledWith(topic, {
      content: 'Second send', client_msg_id: expect.any(String),
    }, undefined);
  });

  it('probes Artifact V2, opens plain handoff iframe from New Artifacts tab and chat link, and attaches artifact_v2_id only while open', async () => {
    const topic = 'p2p_1_440';
    const v2App = {
      id: 'art_v2_todo',
      slug: 'todo-v2',
      title: 'Todo V2',
      visibility: 'private',
      url: 'https://todo-v2.app.catsco.fun',
    };
    api.getAgents.mockResolvedValue({ agents: [{ uid: 440, is_bot: true, cloud_artifacts_enabled: false }] });
    api.getCloudArtifacts.mockResolvedValue({ artifacts: [] });
    api.listArtifactApps.mockResolvedValue({ apps: [] });
    api.listArtifactV2Apps.mockResolvedValue({ apps: [v2App], app_domain: 'app.catsco.fun' });
    api.getMessages.mockResolvedValue({
      messages: [
        {
          id: 501,
          topic_id: topic,
          from_uid: 440,
          type: 'text',
          content: 'Try https://todo-v2.app.catsco.fun/list now',
          created_at: '2026-06-01T12:00:00Z',
        },
      ],
    });

    sourceJourney.enabled = true;
    try {
      const composerQueueStore = createComposerQueueStore(1);
      composerQueueStore.update(topic, () => ({
        items: [{ id: 'q-v2-1', clientId: 'q-v2-1', text: 'Queued follow up', status: 'failed' }],
        waitFor: { task: { topic_id: topic, source_uid: 440, run_id: 'run-1', state: 'completed', updated_at: '2026-06-01T12:00:00Z' }, nextRun: false },
      }));
      await mountTopic(root, topic, {
        user: { ...user, artifact_v2_enabled: true },
        composerQueueStore,
      });
      await act(async () => { await flushPromises(); });

      // Clicking "在侧栏打开" on the chat link opens the plain handoff iframe.
      const openBtn = [...container.querySelectorAll('button')].find((b) => b.textContent.includes('在侧栏打开'));
      expect(openBtn).toBeTruthy();
      await act(async () => {
        Simulate.click(openBtn);
        await flushPromises();
      });

      const iframe = container.querySelector('iframe.cloud-artifacts-v2-frame');
      expect(iframe).toBeTruthy();
      expect(iframe.getAttribute('src')).toBe('/auth/artifact-handoff?redirect=https%3A%2F%2Ftodo-v2.app.catsco.fun%2Flist');
      expect(api.requestArtifactLaunch).not.toHaveBeenCalled();

      // Outgoing message from main composer while V2 iframe is open carries metadata.artifact_v2_id.
      await act(async () => { typeDraft(container.querySelector('textarea.v3-composer-input'), 'Update this list'); });
      await act(async () => { Simulate.click(container.querySelector('button[aria-label="发送"]')); });
      expect(api.sendMessage).toHaveBeenCalledWith(topic, {
        type: 'text',
        content: 'Update this list',
        metadata: { artifact_v2_id: 'art_v2_todo' },
        client_msg_id: expect.any(String),
      }, undefined);

      // Queued follow-up retry while V2 iframe is open also carries metadata.artifact_v2_id.
      const retryQueueBtn = [...container.querySelectorAll('button')].find((b) => b.textContent.includes('重试'));
      expect(retryQueueBtn).toBeTruthy();
      await act(async () => {
        Simulate.click(retryQueueBtn);
        await flushPromises();
      });
      expect(api.sendMessage).toHaveBeenCalledWith(topic, {
        content: 'Queued follow up',
        client_msg_id: 'q-v2-1',
        metadata: { artifact_v2_id: 'art_v2_todo' },
      });

      // Returning to the New Artifacts list clears the iframe and stops sending artifact_v2_id.
      const backBtn = container.querySelector('button[aria-label="Back to New Artifacts"]');
      expect(backBtn).toBeTruthy();
      await act(async () => {
        Simulate.click(backBtn);
        await flushPromises();
      });
      expect(container.querySelector('iframe.cloud-artifacts-v2-frame')).toBeNull();

      await act(async () => { typeDraft(container.querySelector('textarea.v3-composer-input'), 'After closing'); });
      await act(async () => { Simulate.click(container.querySelector('button[aria-label="发送"]')); });
      expect(api.sendMessage).toHaveBeenLastCalledWith(topic, {
        content: 'After closing',
        client_msg_id: expect.any(String),
      }, undefined);
    } finally {
      sourceJourney.enabled = false;
    }
  });

  it('clears activeArtifactV2App when closing the sidebar so reopening shows the New Artifacts list', async () => {
    const topic = 'p2p_1_441';
    const v2App = {
      id: 'art_v2_close',
      slug: 'close-test',
      title: 'Close Test App',
      visibility: 'private',
      url: 'https://close-test.app.catsco.fun',
    };
    api.getAgents.mockResolvedValue({ agents: [{ uid: 441, is_bot: true, cloud_artifacts_enabled: false }] });
    api.getCloudArtifacts.mockResolvedValue({ artifacts: [] });
    api.listArtifactApps.mockResolvedValue({ apps: [] });
    api.listArtifactV2Apps.mockResolvedValue({ apps: [v2App], app_domain: 'app.catsco.fun' });
    api.getMessages.mockResolvedValue({
      messages: [
        {
          id: 502,
          topic_id: topic,
          from_uid: 441,
          type: 'text',
          content: 'Check https://close-test.app.catsco.fun/ now',
          created_at: '2026-06-01T12:00:00Z',
        },
      ],
    });

    sourceJourney.enabled = true;
    try {
      await mountTopic(root, topic, { user: { ...user, artifact_v2_enabled: true } });
      await act(async () => { await flushPromises(); });

      const openBtn = [...container.querySelectorAll('button')].find((b) => b.textContent.includes('在侧栏打开'));
      expect(openBtn).toBeTruthy();
      await act(async () => {
        Simulate.click(openBtn);
        await flushPromises();
      });
      expect(container.querySelector('iframe.cloud-artifacts-v2-frame')).toBeTruthy();

      // Close the entire sidebar via closeSidePanel ("关闭侧栏").
      const closeBtn = container.querySelector('button[aria-label="关闭侧栏"]');
      expect(closeBtn).toBeTruthy();
      await act(async () => {
        Simulate.click(closeBtn);
        await flushPromises();
      });
      expect(container.querySelector('iframe.cloud-artifacts-v2-frame')).toBeNull();

      // Reopen the sidebar on the New Artifacts tab: it MUST show the list,
      // NOT re-mount the previously closed V2 preview iframe!
      await mountTopic(root, topic, {
        user: { ...user, artifact_v2_enabled: true },
        cloudArtifactsRequest: { agentUid: 441, requestId: 1, initialTab: 'artifact_v2' },
      });
      await act(async () => { await flushPromises(); });

      expect(container.querySelector('iframe.cloud-artifacts-v2-frame')).toBeNull();
      expect(container.querySelector('.cloud-artifacts-v2-list')).toBeTruthy();
      expect(container.textContent).toContain('Close Test App');
    } finally {
      sourceJourney.enabled = false;
    }
  });

  it('skips probing /api/v1/artifact-v2/apps when artifact_v2_enabled is not advertised and caches probes when enabled', async () => {
    api.getAgents.mockResolvedValue({ agents: [] });
    api.getMessages.mockResolvedValue({ messages: [] });
    api.listArtifactV2Apps.mockRejectedValue(Object.assign(new Error('not found'), { status: 404 }));

    // Legacy deployment without artifact_v2_enabled on /api/me -> ZERO requests / ZERO 404s.
    await mountTopic(root, 'p2p_1_442');
    await act(async () => { await flushPromises(); });
    expect(api.listArtifactV2Apps).not.toHaveBeenCalled();

    // When advertised on /api/me, a failed probe is still cached once per viewer UID.
    await act(async () => { root.unmount(); });
    root = createRoot(container);
    const v2User = { ...user, artifact_v2_enabled: true };
    await mountTopic(root, 'p2p_1_442', { user: v2User });
    await act(async () => { await flushPromises(); });
    expect(api.listArtifactV2Apps).toHaveBeenCalledTimes(1);

    await act(async () => { root.unmount(); });
    root = createRoot(container);
    await mountTopic(root, 'p2p_1_443', { user: v2User });
    await act(async () => { await flushPromises(); });
    expect(api.listArtifactV2Apps).toHaveBeenCalledTimes(1);
  });

  it('stores the visible Artifact snapshot separately and attaches only its opaque ref', async () => {
    const artifact = {
      id: 'lesson-game',
      agent_uid: '440',
      title: '课堂小游戏',
      kind: 'html',
      url: 'https://artifacts.example.test/by-agent/440/lesson-game/latest/',
      status: 'active',
      publish_version: 2,
      can_delete: true,
    };
    api.getCloudArtifacts.mockResolvedValue({ artifacts: [artifact] });
    api.getAgents.mockResolvedValue({
      agents: [{
        uid: 440,
        username: 'artifact-agent',
        display_name: 'Artifact Agent',
        is_bot: true,
        cloud_artifacts_enabled: true,
      }],
    });

    await mountTopic(root, 'p2p_1_440', {
      cloudArtifactsRequest: { agentUid: 440, requestId: 1 },
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      const artifactsTab = legacyAppsButton(container);
      expect(artifactsTab).not.toBeNull();
      Simulate.click(artifactsTab);
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      const previewButton = container.querySelector('button[aria-label="预览 课堂小游戏"]');
      expect(previewButton).not.toBeNull();
      Simulate.click(previewButton);
      await Promise.resolve();
    });

    const textarea = container.querySelector('textarea.v3-composer-input');
    await act(async () => {
      typeDraft(textarea, '把右边标题改短一点');
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="发送"]'));
      await flushPromises();
    });

    expect(api.createArtifactContextSnapshot).toHaveBeenCalledWith({
      topic_id: 'p2p_1_440',
      artifact_ref: {
        contract_version: 'catsco.artifact-ref.v1',
        id: 'lesson-game',
        displayed_version: 2,
        currently_visible: true,
      },
    }, { timeoutMs: 2200 });
    expect(api.sendMessage).toHaveBeenCalledWith('p2p_1_440', {
      client_msg_id: expect.any(String),
      type: 'text',
      content: '把右边标题改短一点',
      metadata: {
        artifact_context_ref: `acr_${'x'.repeat(43)}`,
      },
    }, undefined);
    expect(container.textContent).not.toContain('lesson-game');
    expect(container.textContent).not.toContain('当前 Artifact');
  });

  it('hands the exact Artifact version to a ready Viewer and reads fresh context from that tab', async () => {
    const artifact = {
      id: 'lesson-game',
      agent_uid: '440',
      title: '课堂小游戏',
      kind: 'html',
      url: 'https://artifacts.example.test/by-agent/440/lesson-game/latest/',
      status: 'active',
      publish_version: 2,
      can_delete: true,
    };
    api.getCloudArtifacts.mockResolvedValue({ artifacts: [artifact] });
    api.getAgents.mockResolvedValue({
      agents: [{
        uid: 440,
        username: 'artifact-agent',
        display_name: 'Artifact Agent',
        is_bot: true,
        cloud_artifacts_enabled: true,
      }],
    });
    const openedWindow = {
      closed: false,
      close: vi.fn(function close() { this.closed = true; }),
      focus: vi.fn(),
      opener: window,
    };
    const replacementWindow = {
      closed: false,
      close: vi.fn(function close() { this.closed = true; }),
      focus: vi.fn(),
      opener: window,
    };
    const openSpy = vi.spyOn(window, 'open')
      .mockReturnValueOnce(openedWindow)
      .mockReturnValueOnce(replacementWindow);

    await mountTopic(root, 'p2p_1_440', {
      cloudArtifactsRequest: { agentUid: 440, requestId: 1 },
    });
    await act(async () => flushPromises());
    await act(async () => {
      Simulate.click(legacyAppsButton(container));
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="预览 课堂小游戏"]'));
      await flushPromises();
    });

    await act(async () => {
      Simulate.click(container.querySelector('.mock-open-artifact-fullscreen'));
      await Promise.resolve();
    });
    await act(async () => {
      Simulate.click(container.querySelector('.mock-open-artifact-fullscreen'));
      await flushPromises();
    });

    expect(container.querySelector('.mock-file-preview')).not.toBeNull();
    expect(openSpy).toHaveBeenCalledTimes(2);
    expect(openedWindow.close).toHaveBeenCalledTimes(1);
    const viewerURL = new URL(openSpy.mock.calls[1][0]);
    expect(viewerURL.pathname).toBe('/artifact-viewer');
    expect(Object.fromEntries(viewerURL.searchParams)).toMatchObject({
      topic: 'p2p_1_440',
      agent: '440',
      artifact: 'lesson-game',
      version: '2',
    });
    expect(openSpy.mock.calls[0][0]).not.toContain('artifacts.example.test');

    const channel = artifactPreviewChannels[0];
    expect(channel).toBeTruthy();
    const identity = {
      topicId: 'p2p_1_440',
      agentUid: 440,
      artifactId: 'lesson-game',
      displayedVersion: 2,
    };
    await act(async () => {
      channel.receive(createArtifactPreviewMessage('viewer_ready', identity, {
        viewer_id: 'viewer_12345678',
        handoff_id: viewerURL.searchParams.get('handoff'),
        context_ref: `acr_${'i'.repeat(43)}`,
      }));
      await flushPromises();
    });
    expect(container.querySelector('.mock-file-preview')).toBeNull();
    expect(replacementWindow.close).not.toHaveBeenCalled();

    channel.onPost = (message) => {
      if (message.type !== 'context_request') return;
      channel.receive(createArtifactPreviewMessage('context_response', identity, {
        viewer_id: 'viewer_12345678',
        handoff_id: viewerURL.searchParams.get('handoff'),
        request_id: message.request_id,
        context_ref: `acr_${'v'.repeat(43)}`,
      }));
    };
    await act(async () => {
      typeDraft(container.querySelector('textarea.v3-composer-input'), '分析全屏页面');
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="发送"]'));
      await flushPromises();
    });

    const contextRequest = channel.posted.find((message) => message.type === 'context_request');
    expect(contextRequest).toMatchObject({
      contract_version: ARTIFACT_PREVIEW_COORDINATION_CONTRACT,
      viewer_id: 'viewer_12345678',
      topic_id: 'p2p_1_440',
      artifact_id: 'lesson-game',
      displayed_version: 2,
    });
    expect(api.createArtifactContextSnapshot).not.toHaveBeenCalled();
    expect(api.sendMessage).toHaveBeenCalledWith('p2p_1_440', {
      client_msg_id: expect.any(String),
      type: 'text',
      content: '分析全屏页面',
      metadata: {
        artifact_context_ref: `acr_${'v'.repeat(43)}`,
      },
    }, undefined);
  });

  it('keeps the sidebar active when the browser blocks the Viewer tab', async () => {
    const artifact = {
      id: 'lesson-game',
      agent_uid: '440',
      title: '课堂小游戏',
      kind: 'html',
      url: 'https://artifacts.example.test/by-agent/440/lesson-game/latest/',
      status: 'active',
      publish_version: 2,
    };
    api.getCloudArtifacts.mockResolvedValue({ artifacts: [artifact] });
    api.getAgents.mockResolvedValue({
      agents: [{
        uid: 440,
        username: 'artifact-agent',
        display_name: 'Artifact Agent',
        is_bot: true,
        cloud_artifacts_enabled: true,
      }],
    });
    vi.spyOn(window, 'open').mockReturnValue(null);

    await mountTopic(root, 'p2p_1_440', {
      cloudArtifactsRequest: { agentUid: 440, requestId: 1 },
    });
    await act(async () => flushPromises());
    await act(async () => {
      Simulate.click(legacyAppsButton(container));
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="预览 课堂小游戏"]'));
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('.mock-open-artifact-fullscreen'));
      await flushPromises();
    });

    expect(container.querySelector('.mock-file-preview')).not.toBeNull();
    expect(feedbackNotify).toHaveBeenCalledWith(expect.objectContaining({
      tone: 'warning',
      message: expect.stringContaining('浏览器拦截'),
    }));
  });

  it('sends the ordinary message when snapshot creation fails', async () => {
    const artifact = {
      id: 'lesson-game',
      agent_uid: '440',
      title: '课堂小游戏',
      kind: 'html',
      url: 'https://artifacts.example.test/by-agent/440/lesson-game/latest/',
      status: 'active',
      publish_version: 2,
      can_delete: true,
    };
    api.getCloudArtifacts.mockResolvedValue({ artifacts: [artifact] });
    api.getAgents.mockResolvedValue({
      agents: [{
        uid: 440,
        username: 'artifact-agent',
        display_name: 'Artifact Agent',
        is_bot: true,
        cloud_artifacts_enabled: true,
      }],
    });
    api.createArtifactContextSnapshot.mockRejectedValueOnce(new Error('snapshot unavailable'));

    await mountTopic(root, 'p2p_1_440', {
      cloudArtifactsRequest: { agentUid: 440, requestId: 1 },
    });
    await act(async () => {
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(legacyAppsButton(container));
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="预览 课堂小游戏"]'));
      await flushPromises();
    });
    await act(async () => {
      typeDraft(container.querySelector('textarea.v3-composer-input'), '正常发送');
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="发送"]'));
      await flushPromises();
    });

    expect(api.createArtifactContextSnapshot).toHaveBeenCalledTimes(1);
    expect(api.sendMessage).toHaveBeenCalledWith('p2p_1_440', expect.objectContaining({ content: '正常发送', client_msg_id: expect.any(String) }), undefined);
  });

  it('invalidates a snapshot that finishes after the preview has closed', async () => {
    let finishSnapshot;
    api.createArtifactContextSnapshot.mockImplementationOnce(() => new Promise((resolve) => {
      finishSnapshot = resolve;
    }));
    const artifact = {
      id: 'lesson-game',
      agent_uid: '440',
      title: '课堂小游戏',
      kind: 'html',
      url: 'https://artifacts.example.test/by-agent/440/lesson-game/latest/',
      status: 'active',
      publish_version: 2,
      can_delete: true,
    };
    api.getCloudArtifacts.mockResolvedValue({ artifacts: [artifact] });
    api.getAgents.mockResolvedValue({
      agents: [{
        uid: 440,
        username: 'artifact-agent',
        display_name: 'Artifact Agent',
        is_bot: true,
        cloud_artifacts_enabled: true,
      }],
    });

    await mountTopic(root, 'p2p_1_440', {
      cloudArtifactsRequest: { agentUid: 440, requestId: 1 },
    });
    await act(async () => {
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(legacyAppsButton(container));
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="预览 课堂小游戏"]'));
      await flushPromises();
    });
    await act(async () => {
      typeDraft(container.querySelector('textarea.v3-composer-input'), '不要绑定旧页面');
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="发送"]'));
      await Promise.resolve();
    });
    expect(finishSnapshot).toEqual(expect.any(Function));

    await act(async () => {
      Simulate.click(container.querySelector('.mock-close-preview'));
      finishSnapshot({
        contract_version: 'catsco.artifact-context-ref.v1',
        context_ref: `acr_${'z'.repeat(43)}`,
      });
      await flushPromises();
    });

    expect(api.invalidateArtifactContextSnapshot).toHaveBeenCalledWith(
      `acr_${'z'.repeat(43)}`,
      { timeoutMs: 2200 },
    );
    expect(api.sendMessage).toHaveBeenCalledWith('p2p_1_440', expect.objectContaining({ content: '不要绑定旧页面', client_msg_id: expect.any(String) }), undefined);
  });

  it('stores the latest bounded iframe observation outside the chat message', async () => {
    const origin = 'https://artifacts.example.test';
    const frameWindow = {
      postMessage(message, targetOrigin) {
        expect(targetOrigin).toBe(origin);
        window.setTimeout(() => {
          const event = new Event('message');
          Object.defineProperties(event, {
            source: { value: frameWindow },
            origin: { value: origin },
            data: {
              value: {
                type: 'catsco.artifact.context.response.v1',
                request_id: message.request_id,
                context: {
                  contract_version: 'catsco.artifact-page-context.v1',
                  observed_at: '2026-08-07T12:00:00Z',
                  selected_text: '企业客户',
                  controls: [{ type: 'checkbox', name: 'feedback', value: 'f12', checked: true }],
                },
              },
            },
          });
          window.dispatchEvent(event);
        }, 0);
      },
    };
    const artifact = {
      id: 'lesson-game',
      agent_uid: '440',
      title: '课堂小游戏',
      kind: 'html',
      url: `${origin}/by-agent/440/lesson-game/latest/`,
      status: 'active',
      publish_version: 2,
      can_delete: true,
      artifact_frame_binding: {
        frame: { contentWindow: frameWindow },
        artifactId: 'lesson-game',
        agentUid: 440,
        url: `${origin}/by-agent/440/lesson-game/latest/`,
      },
    };
    api.getCloudArtifacts.mockResolvedValue({ artifacts: [artifact] });
    api.getAgents.mockResolvedValue({
      agents: [{
        uid: 440,
        username: 'artifact-agent',
        display_name: 'Artifact Agent',
        is_bot: true,
        cloud_artifacts_enabled: true,
      }],
    });

    await mountTopic(root, 'p2p_1_440', {
      cloudArtifactsRequest: { agentUid: 440, requestId: 1 },
    });
    await act(async () => {
      await flushPromises();
    });
    await act(async () => {
      const artifactsTab = legacyAppsButton(container);
      expect(artifactsTab).not.toBeNull();
      Simulate.click(artifactsTab);
      await flushPromises();
    });
    await act(async () => {
      const previewButton = container.querySelector('button[aria-label="预览 课堂小游戏"]');
      expect(previewButton).not.toBeNull();
      Simulate.click(previewButton);
      await flushPromises();
    });

    const textarea = container.querySelector('textarea.v3-composer-input');
    await act(async () => {
      typeDraft(textarea, '分析这些');
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="发送"]'));
      await new Promise((resolve) => setTimeout(resolve, 5));
      await flushPromises();
    });

    expect(api.createArtifactContextSnapshot).toHaveBeenCalledWith({
      topic_id: 'p2p_1_440',
      artifact_ref: {
        contract_version: 'catsco.artifact-ref.v1',
        id: 'lesson-game',
        displayed_version: 2,
        currently_visible: true,
      },
      page_context: {
        contract_version: 'catsco.artifact-page-context.v1',
        observed_at: '2026-08-07T12:00:00Z',
        selected_text: '企业客户',
        controls: [{ type: 'checkbox', name: 'feedback', value: 'f12', checked: true }],
      },
    }, { timeoutMs: 2200 });
    expect(api.sendMessage).toHaveBeenCalledWith('p2p_1_440', {
      client_msg_id: expect.any(String),
      type: 'text',
      content: '分析这些',
      metadata: {
        artifact_context_ref: `acr_${'x'.repeat(43)}`,
      },
    }, undefined);
  });

  it('routes a result only to the preview that owns the current context snapshot', async () => {
    const origin = 'https://artifacts.example.test';
    const resultId = `arr_${'r'.repeat(43)}`;
    let appliedResult = null;
    const frameWindow = {
      postMessage(message) {
        if (message.type === 'catsco.artifact.context.request.v1') {
          window.setTimeout(() => dispatchFrameMessage(frameWindow, origin, {
            type: 'catsco.artifact.context.response.v1',
            request_id: message.request_id,
            context: {
              contract_version: 'catsco.artifact-page-context.v1',
              observed_at: '2026-08-25T03:00:00Z',
              semantic_context: { view: 'risk-register', state_revision: '42' },
            },
          }), 0);
          return;
        }
        if (message.type === 'catsco.artifact.result.request.v1') {
          appliedResult = message.result;
          window.setTimeout(() => dispatchFrameMessage(frameWindow, origin, {
            type: 'catsco.artifact.result.response.v1',
            request_id: message.request_id,
            receipt: {
              contract_version: 'catsco.artifact-result-receipt.v1',
              result_id: resultId,
              status: 'applied',
              receipt: { created: 1, state_revision: '43' },
            },
          }), 0);
        }
      },
    };
    const artifact = {
      id: 'lesson-game',
      agent_uid: '440',
      title: '风险台账',
      kind: 'html',
      url: `${origin}/by-agent/440/lesson-game/latest/`,
      status: 'active',
      publish_version: 2,
      can_delete: true,
      artifact_frame_binding: {
        frame: { contentWindow: frameWindow },
        artifactId: 'lesson-game',
        agentUid: 440,
        url: `${origin}/by-agent/440/lesson-game/latest/`,
      },
    };
    api.getCloudArtifacts.mockResolvedValue({ artifacts: [artifact] });
    api.getAgents.mockResolvedValue({
      agents: [{ uid: 440, is_bot: true, cloud_artifacts_enabled: true }],
    });

    await mountTopic(root, 'p2p_1_440', {
      cloudArtifactsRequest: { agentUid: 440, requestId: 1 },
    });
    await act(async () => { await flushPromises(); });
    await act(async () => {
      Simulate.click(legacyAppsButton(container));
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="预览 风险台账"]'));
      await flushPromises();
    });
    await act(async () => {
      typeDraft(container.querySelector('textarea.v3-composer-input'), '把风险写进当前台账');
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="发送"]'));
      await new Promise((resolve) => setTimeout(resolve, 5));
      await flushPromises();
    });

    const request = {
      type: 'request',
      origin_node_id: 'catsco-node-1',
      context_ref: `acr_${'x'.repeat(43)}`,
      writeback_ref: `awr_${'w'.repeat(43)}`,
      topic_id: 'p2p_1_440',
      agent_uid: '440',
      artifact_id: 'lesson-game',
      displayed_version: 2,
      sink_id: 'risk-items.upsert.v1',
      result_id: resultId,
      expected_state_revision: '42',
      payload: { items: [{ title: '延期风险' }] },
    };
    await act(async () => {
      wsHandler({ artifact_result: request });
      await new Promise((resolve) => setTimeout(resolve, 5));
      await flushPromises();
    });

    expect(appliedResult).toEqual({
      contract_version: 'catsco.artifact-result.v1',
      artifact_id: 'lesson-game',
      displayed_version: 2,
      sink_id: 'risk-items.upsert.v1',
      result_id: resultId,
      expected_state_revision: '42',
      payload: { items: [{ title: '延期风险' }] },
    });
    expect(wsSendArtifactResultReceipt).toHaveBeenCalledWith(expect.objectContaining({
      type: 'receipt',
      context_ref: `acr_${'x'.repeat(43)}`,
      result_id: resultId,
      receipt: expect.objectContaining({ status: 'applied' }),
    }));

    wsSendArtifactResultReceipt.mockClear();
    await act(async () => {
      wsHandler({
        artifact_result: {
          ...request,
          context_ref: `acr_${'z'.repeat(43)}`,
          result_id: `arr_${'q'.repeat(43)}`,
        },
      });
      await flushPromises();
    });
    expect(wsSendArtifactResultReceipt).not.toHaveBeenCalled();
  });

  it('drops a result response that arrives after the preview is closed', async () => {
    const origin = 'https://artifacts.example.test';
    const resultId = `arr_${'c'.repeat(43)}`;
    let respondToResult = null;
    const frameWindow = {
      postMessage(message, targetOrigin) {
        expect(targetOrigin).toBe(origin);
        if (message.type === 'catsco.artifact.context.request.v1') {
          dispatchFrameMessage(frameWindow, origin, {
            type: 'catsco.artifact.context.response.v1',
            request_id: message.request_id,
            context: {
              contract_version: 'catsco.artifact-page-context.v1',
              observed_at: '2026-08-25T03:00:00Z',
              selected_text: '待回写页面',
            },
          });
          return;
        }
        if (message.type === 'catsco.artifact.result.request.v1') {
          respondToResult = () => dispatchFrameMessage(frameWindow, origin, {
            type: 'catsco.artifact.result.response.v1',
            request_id: message.request_id,
            receipt: {
              contract_version: 'catsco.artifact-result-receipt.v1',
              result_id: resultId,
              status: 'applied',
            },
          });
        }
      },
    };
    const artifactURL = `${origin}/by-agent/440/close-race/latest/`;
    const artifact = {
      id: 'close-race',
      agent_uid: '440',
      title: '关闭竞态',
      kind: 'html',
      url: artifactURL,
      status: 'active',
      publish_version: 1,
      can_delete: true,
      artifact_frame_binding: {
        frame: { contentWindow: frameWindow },
        artifactId: 'close-race',
        agentUid: 440,
        url: artifactURL,
      },
    };
    api.getCloudArtifacts.mockResolvedValue({ artifacts: [artifact] });
    api.getAgents.mockResolvedValue({
      agents: [{ uid: 440, is_bot: true, cloud_artifacts_enabled: true }],
    });

    await mountTopic(root, 'p2p_1_440', {
      cloudArtifactsRequest: { agentUid: 440, requestId: 1 },
    });
    await act(async () => { await flushPromises(); });
    await act(async () => {
      Simulate.click(legacyAppsButton(container));
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="预览 关闭竞态"]'));
      await flushPromises();
    });
    await act(async () => {
      typeDraft(container.querySelector('textarea.v3-composer-input'), '写回关闭竞态');
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="发送"]'));
      await flushPromises();
    });

    wsSendArtifactResultReceipt.mockClear();
    await act(async () => {
      wsHandler({
        artifact_result: {
          type: 'request',
          origin_node_id: 'catsco-node-1',
          context_ref: `acr_${'x'.repeat(43)}`,
          writeback_ref: `awr_${'w'.repeat(43)}`,
          topic_id: 'p2p_1_440',
          agent_uid: '440',
          artifact_id: 'close-race',
          displayed_version: 1,
          sink_id: 'items.upsert.v1',
          result_id: resultId,
          payload: { items: [{ title: '不应回写' }] },
        },
      });
      await flushPromises();
    });
    expect(respondToResult).toEqual(expect.any(Function));

    await act(async () => {
      Simulate.click(container.querySelector('button.mock-close-preview'));
      await flushPromises();
    });
    await act(async () => {
      respondToResult();
      await flushPromises();
    });

    expect(wsSendArtifactResultReceipt).not.toHaveBeenCalled();
  });

  it('returns a failed receipt when a same-origin opaque Artifact has no bridge support', async () => {
    vi.stubGlobal('MessageChannel', undefined);
    const artifactURL = new URL(
      '/artifacts/by-agent/440/legacy-game/latest/',
      window.location.origin,
    ).toString();
    const resultId = `arr_${'o'.repeat(43)}`;
    const frameWindow = { postMessage: vi.fn() };
    const artifact = {
      id: 'legacy-game',
      agent_uid: '440',
      title: '旧版小游戏',
      kind: 'html',
      url: artifactURL,
      status: 'active',
      publish_version: 1,
      can_delete: true,
      artifact_frame_binding: {
        frame: { contentWindow: frameWindow },
        artifactId: 'legacy-game',
        agentUid: 440,
        url: artifactURL,
        bridge: 'catsco.artifact-frame-bridge.v1',
        bridgeNonce: 'legacy-bridge-nonce',
        bridgeReady: true,
      },
    };
    api.getCloudArtifacts.mockResolvedValue({ artifacts: [artifact] });
    api.getAgents.mockResolvedValue({
      agents: [{ uid: 440, is_bot: true, cloud_artifacts_enabled: true }],
    });

    await mountTopic(root, 'p2p_1_440', {
      cloudArtifactsRequest: { agentUid: 440, requestId: 1 },
    });
    await act(async () => { await flushPromises(); });
    await act(async () => {
      Simulate.click(legacyAppsButton(container));
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="预览 旧版小游戏"]'));
      await flushPromises();
    });
    await act(async () => {
      typeDraft(container.querySelector('textarea.v3-composer-input'), '把结果写回旧版页面');
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="发送"]'));
      await flushPromises();
    });

    const request = {
      type: 'request',
      origin_node_id: 'catsco-node-1',
      context_ref: `acr_${'x'.repeat(43)}`,
      writeback_ref: `awr_${'w'.repeat(43)}`,
      topic_id: 'p2p_1_440',
      agent_uid: '440',
      artifact_id: 'legacy-game',
      displayed_version: 1,
      sink_id: 'items.upsert.v1',
      result_id: resultId,
      payload: { items: [{ title: '不应发送到旧页面' }] },
    };
    await act(async () => {
      wsHandler({ artifact_result: request });
      await flushPromises();
    });

    expect(frameWindow.postMessage).toHaveBeenCalledWith(
      { type: 'catsco.artifact.host.connect.v1' },
      window.location.origin,
    );
    expect(frameWindow.postMessage.mock.calls.some(
      ([message]) => message?.type === 'catsco.artifact.result.request.v1',
    )).toBe(false);
    expect(wsSendArtifactResultReceipt).toHaveBeenCalledWith(expect.objectContaining({
      type: 'receipt',
      result_id: resultId,
      receipt: {
        contract_version: 'catsco.artifact-result-receipt.v1',
        result_id: resultId,
        status: 'failed',
        code: 'opaque_frame_bridge_required',
      },
    }));
  });

  it.each([
    { legacyArtifactsEnabled: true, group: false },
    { legacyArtifactsEnabled: false, group: false },
    { legacyArtifactsEnabled: true, group: true },
    { legacyArtifactsEnabled: false, group: true },
  ])('accepts task requests from a gateway application frame (%j)', async ({ legacyArtifactsEnabled, group }) => {
    const topic = group ? 'grp_90' : 'p2p_1_440';
    const origin = 'https://artifact.catsco.cc';
    const taskId = `atk_${'g'.repeat(43)}`;
    const taskRef = `atr_${'h'.repeat(43)}`;
    const posted = [];
    const frameWindow = {
      postMessage(message, targetOrigin) {
        expect(targetOrigin).toBe(origin);
        posted.push(message);
        if (message.type === 'catsco.artifact.context.request.v1') {
          window.setTimeout(() => dispatchFrameMessage(frameWindow, origin, {
            type: 'catsco.artifact.context.response.v1',
            request_id: message.request_id,
            context: {
              contract_version: 'catsco.artifact-page-context.v1',
              observed_at: '2026-08-26T03:00:00Z',
              semantic_context: { view: 'gateway' },
            },
          }), 0);
        }
      },
    };
    const artifact = {
      ...promoRegistryArtifact,
      agent_uid: '440',
      kind: 'html',
      url: `${origin}/promo-content-studio/`,
    };
    api.getCloudArtifacts.mockResolvedValue({ artifacts: [artifact] });
    api.listArtifactApps.mockResolvedValue({
      apps: [{
        ...promoGatewayApp,
      }],
    });
    api.requestArtifactLaunch.mockResolvedValue({
      launch_url: `${origin}/_launch/gateway-task?next=/promo-content-studio/`,
    });
    api.getAgents.mockResolvedValue({
      agents: [{ uid: 440, is_bot: true, cloud_artifacts_enabled: legacyArtifactsEnabled }],
    });
    if (group) api.getGroupInfo.mockResolvedValue({
      group: { id: 90, name: 'Shared application conversation', is_agent_task: false },
      members: [
        { user_id: 1, display_name: 'Me', is_bot: false },
        { user_id: 2, display_name: 'Collaborator', is_bot: false },
        { user_id: 440, display_name: 'Agent', is_bot: true },
      ],
    });
    api.createArtifactTask.mockResolvedValue({
      contract_version: 'catsco.artifact-task-ref.v1',
      task_id: taskId,
      task_ref: taskRef,
      status: 'submitted',
      delivery_status: 'pending',
      visible_message: '来自「宣传内容产出应用」：准备发布清单',
      expires_at: '2026-08-26T12:00:00Z',
    });
    api.getArtifactTask.mockResolvedValue({
      contract_version: 'catsco.artifact-task-status.v1',
      task_id: taskId,
      status: 'submitted',
      delivery_status: 'pending',
      expires_at: '2026-08-26T12:00:00Z',
    });

    await mountTopic(root, topic, {
      ...(group ? { isGroup: true, groupId: 90 } : {}),
      cloudArtifactsRequest: { agentUid: 440, requestId: 1, initialTab: 'gateway' },
    });
    await act(async () => { await flushPromises(); });
    await act(async () => {
      Simulate.click(container.querySelector('.cloud-artifact-main'));
      await flushPromises();
    });

    const frame = activeGatewayFrame(container);
    expect(frame).not.toBeNull();
    Object.defineProperty(frame, 'contentWindow', {
      configurable: true,
      value: frameWindow,
    });
    await act(async () => {
      Simulate.load(frame);
      await Promise.resolve();
    });
    await act(async () => { await flushPromises(); });
    expect(posted.some((message) => message.type === 'catsco.artifact.host.connect.v1')).toBe(true);

    api.createArtifactContextSnapshot.mockClear();
    api.sendMessage.mockClear();
    await act(async () => {
      typeDraft(container.querySelector('textarea.v3-composer-input'), '网关旁的普通消息');
      await Promise.resolve();
    });
    await act(async () => {
      expect(container.querySelector('textarea.v3-composer-input')?.value).toBe('网关旁的普通消息');
      expect(container.querySelector('button[aria-label="发送"]')?.disabled).toBe(false);
      Simulate.click(container.querySelector('button[aria-label="发送"]'));
      await flushPromises();
    });
    expect(api.createArtifactContextSnapshot).not.toHaveBeenCalled();
    expect(api.sendMessage).toHaveBeenCalledWith(topic, expect.objectContaining({ content: '网关旁的普通消息', client_msg_id: expect.any(String) }), undefined);

    await act(async () => {
      dispatchFrameMessage(frameWindow, origin, {
        type: 'catsco.artifact.task.request.v1',
        request_id: 'gateway-task-request-1',
        intent_id: 'tasks.create.v1',
        payload: { title: '准备发布清单' },
      });
      await new Promise((resolve) => setTimeout(resolve, 5));
      await flushPromises(12);
    });

    expect(api.createArtifactTask).toHaveBeenCalledWith({
      topic_id: topic,
      artifact_ref: {
        contract_version: 'catsco.artifact-ref.v1',
        id: artifact.id,
        displayed_version: artifact.publish_version,
        currently_visible: true,
      },
      intent_id: 'tasks.create.v1',
      payload: { title: '准备发布清单' },
      page_context: expect.objectContaining({
        semantic_context: { view: 'gateway' },
      }),
    }, { timeoutMs: 5000 });
    expect(posted).toContainEqual(expect.objectContaining({
      type: 'catsco.artifact.task.accepted.v1',
      request_id: 'gateway-task-request-1',
      task: expect.objectContaining({ task_id: taskId, status: 'submitted' }),
    }));

    api.createArtifactTask.mockClear();
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="返回应用列表"]'));
      await flushPromises();
      dispatchFrameMessage(frameWindow, origin, {
        type: 'catsco.artifact.task.request.v1',
        request_id: 'gateway-task-after-close',
        intent_id: 'tasks.create.v1',
        payload: { title: 'must not run after close' },
      });
      await flushPromises();
    });
    expect(api.createArtifactTask).not.toHaveBeenCalled();
  });

  it.each(['p2p', 'agent-task'])('rejects a gateway panel bot that differs from the resolved %s Artifact bot', async (conversation) => {
    const group = conversation === 'agent-task';
    const origin = 'https://artifact.catsco.cc';
    const posted = [];
    const frameWindow = {
      postMessage(message, targetOrigin) {
        expect(targetOrigin).toBe(origin);
        posted.push(message);
        if (message.type === 'catsco.artifact.context.request.v1') {
          window.setTimeout(() => dispatchFrameMessage(frameWindow, origin, {
            type: 'catsco.artifact.context.response.v1',
            request_id: message.request_id,
            context: {
              contract_version: 'catsco.artifact-page-context.v1',
              observed_at: '2026-08-26T03:00:00Z',
              semantic_context: { view: 'gateway' },
            },
          }), 0);
        }
      },
    };
    api.getAgents.mockResolvedValue({
      agents: [440, 441].map((uid) => ({ uid, is_bot: true, cloud_artifacts_enabled: true })),
    });
    if (group) api.getGroupInfo.mockResolvedValue({
      group: { id: 90, name: 'Agent task conversation', is_agent_task: true },
      members: [
        { user_id: 1, display_name: 'Me', is_bot: false },
        { user_id: 440, display_name: 'Conversation agent', is_bot: true },
      ],
    });
    // Both bots have valid registry metadata. Only the resolved conversation
    // bot differs from the panel selection, so neither missing metadata nor a
    // panel/registry mismatch can explain the rejection.
    api.getCloudArtifacts.mockImplementation(async (agentUid) => ({
      artifacts: [{ ...promoRegistryArtifact, agent_uid: String(agentUid) }],
    }));
    api.listArtifactApps.mockResolvedValue({ apps: [promoGatewayApp] });
    api.requestArtifactLaunch.mockResolvedValue({
      launch_url: `${origin}/_launch/gateway-task?next=/promo-content-studio/`,
    });

    await mountTopic(root, group ? 'grp_90' : 'p2p_1_440', {
      ...(group ? { isGroup: true, groupId: 90 } : {}),
      cloudArtifactsRequest: { agentUid: 441, requestId: 1, initialTab: 'gateway' },
    });
    await act(async () => { await flushPromises(); });
    await act(async () => {
      Simulate.click(container.querySelector('.cloud-artifact-main'));
      await flushPromises();
    });

    const frame = activeGatewayFrame(container);
    expect(frame).not.toBeNull();
    Object.defineProperty(frame, 'contentWindow', { configurable: true, value: frameWindow });
    await act(async () => {
      Simulate.load(frame);
      await flushPromises();
      dispatchFrameMessage(frameWindow, origin, {
        type: 'catsco.artifact.task.request.v1',
        request_id: 'gateway-wrong-agent',
        intent_id: 'tasks.create.v1',
        payload: { title: 'must not run for a different bot' },
      });
      await new Promise((resolve) => setTimeout(resolve, 5));
      await flushPromises(12);
    });

    expect(api.createArtifactTask).not.toHaveBeenCalled();
    expect(api.createArtifactContextSnapshot).not.toHaveBeenCalled();
    expect(posted.some((message) => message.type === 'catsco.artifact.host.connect.v1')).toBe(false);
  });

  it('turns a declared page action into one visible Agent turn and routes its result back', async () => {
    const origin = 'https://artifacts.example.test';
    const taskId = `atk_${'t'.repeat(43)}`;
    const taskRef = `atr_${'q'.repeat(43)}`;
    const resultId = `arr_${'r'.repeat(43)}`;
    const posted = [];
    let appliedResult = null;
    const frameWindow = {
      postMessage(message, targetOrigin) {
        expect(targetOrigin).toBe(origin);
        posted.push(message);
        if (message.type === 'catsco.artifact.context.request.v1') {
          window.setTimeout(() => dispatchFrameMessage(frameWindow, origin, {
            type: 'catsco.artifact.context.response.v1',
            request_id: message.request_id,
            context: {
              contract_version: 'catsco.artifact-page-context.v1',
              observed_at: '2026-08-26T03:00:00Z',
              semantic_context: { view: 'board', selected_task: 'task-7' },
            },
          }), 0);
        }
        if (message.type === 'catsco.artifact.result.request.v1') {
          appliedResult = message.result;
          window.setTimeout(() => dispatchFrameMessage(frameWindow, origin, {
            type: 'catsco.artifact.result.response.v1',
            request_id: message.request_id,
            receipt: {
              contract_version: 'catsco.artifact-result-receipt.v1',
              result_id: resultId,
              status: 'applied',
              receipt: { created: 1, state_revision: '8' },
            },
          }), 0);
        }
      },
    };
    const artifact = {
      id: 'task-board',
      agent_uid: '440',
      title: '任务看板',
      kind: 'mini_app',
      url: `${origin}/by-agent/440/task-board/latest/`,
      status: 'active',
      publish_version: 3,
      can_delete: true,
      artifact_frame_binding: {
        frame: { contentWindow: frameWindow },
        artifactId: 'task-board',
        agentUid: 440,
        url: `${origin}/by-agent/440/task-board/latest/`,
      },
    };
    api.getCloudArtifacts.mockResolvedValue({ artifacts: [artifact] });
    api.getAgents.mockResolvedValue({
      agents: [{ uid: 440, is_bot: true, cloud_artifacts_enabled: true }],
    });
    api.createArtifactTask.mockResolvedValue({
      contract_version: 'catsco.artifact-task-ref.v1',
      task_id: taskId,
      task_ref: taskRef,
      status: 'submitted',
      delivery_status: 'pending',
      visible_message: '来自「任务看板」：创建任务',
      expires_at: '2026-08-26T12:00:00Z',
    });
    const pendingTaskStatus = {
      contract_version: 'catsco.artifact-task-status.v1',
      task_id: taskId,
      status: 'submitted',
      delivery_status: 'pending',
      updated_at: '2026-08-26T03:00:00Z',
      expires_at: '2026-08-26T12:00:00Z',
    };
    const deliveredTaskStatus = {
      contract_version: 'catsco.artifact-task-status.v1',
      task_id: taskId,
      status: 'running',
      delivery_status: 'delivered',
      run_id: 'run-42',
      updated_at: '2026-08-26T03:00:01Z',
      expires_at: '2026-08-26T12:00:00Z',
    };
    let taskStatusReads = 0;
    api.getArtifactTask.mockImplementation(async () => {
      taskStatusReads += 1;
      return taskStatusReads <= 6 ? pendingTaskStatus : deliveredTaskStatus;
    });
    api.sendMessage
      .mockRejectedValueOnce(new TypeError('response connection closed'))
      .mockRejectedValueOnce(new TypeError('response connection still closed'));
    api.failArtifactTask.mockRejectedValueOnce(Object.assign(
      new Error('Artifact task delivery is still in progress'),
      {
        status: 409,
        data: { code: 'artifact_task_delivery_pending', delivery_status: 'pending' },
      },
    ));

    await mountTopic(root, 'p2p_1_440', {
      cloudArtifactsRequest: { agentUid: 440, requestId: 1 },
    });
    await act(async () => { await flushPromises(); });
    await act(async () => {
      Simulate.click(legacyAppsButton(container));
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="预览 任务看板"]'));
      await flushPromises();
    });
    expect(posted.some(message => message.type === 'catsco.artifact.host.connect.v1')).toBe(true);

    await act(async () => {
      dispatchFrameMessage({ postMessage() {} }, origin, {
        type: 'catsco.artifact.task.request.v1',
        request_id: 'task-request-bad-source',
        intent_id: 'tasks.create.v1',
        payload: { title: 'must not run' },
      });
      await flushPromises();
    });
    expect(api.createArtifactTask).not.toHaveBeenCalled();

    feedbackConfirm.mockResolvedValueOnce(false);
    await act(async () => {
      dispatchFrameMessage(frameWindow, origin, {
        type: 'catsco.artifact.task.request.v1',
        request_id: 'task-request-raw-bypass',
        intent_id: 'tasks.create.v1',
        payload: { title: 'must require Host confirmation' },
      });
      await flushPromises();
    });
    expect(feedbackConfirm).toHaveBeenCalledWith(expect.objectContaining({
      confirmLabel: '确认发送',
    }));
    expect(api.createArtifactTask).not.toHaveBeenCalled();
    expect(posted).toContainEqual(expect.objectContaining({
      type: 'catsco.artifact.task.rejected.v1',
      request_id: 'task-request-raw-bypass',
      code: 'task_request_cancelled',
    }));

    await act(async () => {
      dispatchFrameMessage(frameWindow, origin, {
        type: 'catsco.artifact.task.request.v1',
        request_id: 'task-request-42',
        intent_id: 'tasks.create.v1',
        payload: { title: '准备发布清单' },
      });
      await vi.waitFor(() => {
        expect(posted.some(message => message.type === 'catsco.artifact.task.status.v1'
          && message.task?.delivery_status === 'delivered')).toBe(true);
      }, { timeout: 3000 });
      await flushPromises();
    });

    expect(api.createArtifactTask).toHaveBeenCalledWith({
      topic_id: 'p2p_1_440',
      artifact_ref: {
        contract_version: 'catsco.artifact-ref.v1',
        id: 'task-board',
        displayed_version: 3,
        currently_visible: true,
      },
      intent_id: 'tasks.create.v1',
      payload: { title: '准备发布清单' },
      page_context: expect.objectContaining({
        semantic_context: { selected_task: 'task-7', view: 'board' },
      }),
    }, { timeoutMs: 5000 });
    expect(api.sendMessage).toHaveBeenCalledWith('p2p_1_440', {
      type: 'text',
      content: '来自「任务看板」：创建任务',
      client_msg_id: `artifact-task:${taskId}`,
      metadata: { artifact_task_ref: taskRef },
    });
    expect(api.sendMessage).toHaveBeenCalledTimes(2);
    expect(api.failArtifactTask).toHaveBeenCalledWith(taskId, { timeoutMs: 5000 });
    const accepted = posted.find(message => message.type === 'catsco.artifact.task.accepted.v1');
    expect(accepted).toMatchObject({
      request_id: 'task-request-42',
      task: { task_id: taskId, status: 'submitted', delivery_status: 'pending' },
    });
    expect(JSON.stringify(accepted)).not.toContain(taskRef);
    expect(posted).toContainEqual(expect.objectContaining({
      type: 'catsco.artifact.task.status.v1',
      task: expect.objectContaining({
        task_id: taskId,
        status: 'running',
        delivery_status: 'delivered',
      }),
    }));
    expect(posted).not.toContainEqual(expect.objectContaining({
      type: 'catsco.artifact.task.rejected.v1',
      request_id: 'task-request-42',
    }));

    await act(async () => {
      wsHandler({
        artifact_result: {
          type: 'request',
          origin_node_id: 'catsco-node-1',
          task_id: taskId,
          writeback_ref: `awr_${'w'.repeat(43)}`,
          topic_id: 'p2p_1_440',
          agent_uid: '440',
          artifact_id: 'task-board',
          displayed_version: 3,
          sink_id: 'tasks.upsert.v1',
          result_id: resultId,
          payload: { items: [{ title: '准备发布清单' }] },
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 5));
      await flushPromises();
    });
    expect(appliedResult).toMatchObject({
      artifact_id: 'task-board',
      sink_id: 'tasks.upsert.v1',
      result_id: resultId,
    });
    expect(appliedResult.task_id).toBeUndefined();
    expect(wsSendArtifactResultReceipt).toHaveBeenCalledWith(expect.objectContaining({
      task_id: taskId,
      result_id: resultId,
      receipt: expect.objectContaining({ status: 'applied' }),
    }));
  });

  it('does not deliver a task turn when the preview changes after task creation started', async () => {
    const origin = 'https://artifacts.example.test';
    const taskId = `atk_${'s'.repeat(43)}`;
    const taskRef = `atr_${'p'.repeat(43)}`;
    let resolveCreate;
    const frameWindow = {
      postMessage(message, targetOrigin) {
        expect(targetOrigin).toBe(origin);
        if (message.type === 'catsco.artifact.context.request.v1') {
          window.setTimeout(() => dispatchFrameMessage(frameWindow, origin, {
            type: 'catsco.artifact.context.response.v1',
            request_id: message.request_id,
            context: {
              contract_version: 'catsco.artifact-page-context.v1',
              observed_at: '2026-08-26T03:00:00Z',
            },
          }), 0);
        }
      },
    };
    const artifact = {
      id: 'task-board',
      agent_uid: '440',
      title: '任务看板',
      kind: 'mini_app',
      url: `${origin}/by-agent/440/task-board/latest/`,
      status: 'active',
      publish_version: 3,
      can_delete: true,
      artifact_frame_binding: {
        frame: { contentWindow: frameWindow },
        artifactId: 'task-board',
        agentUid: 440,
        url: `${origin}/by-agent/440/task-board/latest/`,
      },
    };
    api.getCloudArtifacts.mockResolvedValue({ artifacts: [artifact] });
    api.getAgents.mockResolvedValue({
      agents: [{ uid: 440, is_bot: true, cloud_artifacts_enabled: true }],
    });
    api.createArtifactTask.mockReturnValue(new Promise((resolvePromise) => {
      resolveCreate = resolvePromise;
    }));

    await mountTopic(root, 'p2p_1_440', {
      cloudArtifactsRequest: { agentUid: 440, requestId: 1 },
    });
    await act(async () => { await flushPromises(); });
    await act(async () => {
      Simulate.click(legacyAppsButton(container));
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="预览 任务看板"]'));
      await flushPromises();
    });
    await act(async () => {
      dispatchFrameMessage(frameWindow, origin, {
        type: 'catsco.artifact.task.request.v1',
        request_id: 'task-request-stale-after-create',
        intent_id: 'tasks.create.v1',
        payload: { title: '不应发送' },
      });
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
      await flushPromises();
    });
    expect(api.createArtifactTask).toHaveBeenCalledTimes(1);

    await act(async () => {
      Simulate.click(container.querySelector('.mock-close-preview'));
      resolveCreate({
        contract_version: 'catsco.artifact-task-ref.v1',
        task_id: taskId,
        task_ref: taskRef,
        status: 'submitted',
        delivery_status: 'pending',
        visible_message: '来自「任务看板」：创建任务',
        expires_at: '2026-08-26T12:00:00Z',
      });
      await flushPromises();
    });

    expect(api.sendMessage).not.toHaveBeenCalled();
    expect(api.failArtifactTask).toHaveBeenCalledWith(taskId, { timeoutMs: 5000 });
  });

  it('drops a stale Artifact reference when the preview closes during page capture', async () => {
    const origin = 'https://artifacts.example.test';
    let respondToSnapshot = null;
    const frameWindow = {
      postMessage(message, targetOrigin) {
        expect(targetOrigin).toBe(origin);
        respondToSnapshot = () => {
          const event = new Event('message');
          Object.defineProperties(event, {
            source: { value: frameWindow },
            origin: { value: origin },
            data: {
              value: {
                type: 'catsco.artifact.context.response.v1',
                request_id: message.request_id,
                context: {
                  contract_version: 'catsco.artifact-page-context.v1',
                  observed_at: '2026-08-10T12:00:00Z',
                  selected_text: '旧页面状态',
                },
              },
            },
          });
          window.dispatchEvent(event);
        };
      },
    };
    const artifact = {
      id: 'lesson-game',
      agent_uid: '440',
      title: '课堂小游戏',
      kind: 'html',
      url: `${origin}/by-agent/440/lesson-game/latest/`,
      status: 'active',
      publish_version: 2,
      can_delete: true,
      artifact_frame_binding: {
        frame: { contentWindow: frameWindow },
        artifactId: 'lesson-game',
        agentUid: 440,
        url: `${origin}/by-agent/440/lesson-game/latest/`,
      },
    };
    api.getCloudArtifacts.mockResolvedValue({ artifacts: [artifact] });
    api.getAgents.mockResolvedValue({
      agents: [{
        uid: 440,
        username: 'artifact-agent',
        display_name: 'Artifact Agent',
        is_bot: true,
        cloud_artifacts_enabled: true,
      }],
    });

    await mountTopic(root, 'p2p_1_440', {
      cloudArtifactsRequest: { agentUid: 440, requestId: 1 },
    });
    await act(async () => {
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(legacyAppsButton(container));
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="预览 课堂小游戏"]'));
      await flushPromises();
    });

    await act(async () => {
      typeDraft(container.querySelector('textarea.v3-composer-input'), '分析这些');
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="发送"]'));
      await Promise.resolve();
    });
    expect(respondToSnapshot).toEqual(expect.any(Function));

    await act(async () => {
      Simulate.click(container.querySelector('.mock-close-preview'));
      respondToSnapshot();
      await flushPromises();
    });

    expect(api.sendMessage).toHaveBeenCalledWith('p2p_1_440', expect.objectContaining({ content: '分析这些', client_msg_id: expect.any(String) }), undefined);
  });

  it('does not rebind an in-flight message when the user switches to another Artifact', async () => {
    const origin = 'https://artifacts.example.test';
    let respondToFirstSnapshot = null;
    const firstFrameWindow = {
      postMessage(message) {
        respondToFirstSnapshot = () => {
          const event = new Event('message');
          Object.defineProperties(event, {
            source: { value: firstFrameWindow },
            origin: { value: origin },
            data: {
              value: {
                type: 'catsco.artifact.context.response.v1',
                request_id: message.request_id,
                context: {
                  contract_version: 'catsco.artifact-page-context.v1',
                  observed_at: '2026-08-10T12:00:00Z',
                  selected_text: 'Artifact A',
                },
              },
            },
          });
          window.dispatchEvent(event);
        };
      },
    };
    const artifacts = [
      {
        id: 'lesson-game',
        agent_uid: '440',
        title: '课堂小游戏',
        kind: 'html',
        url: `${origin}/by-agent/440/lesson-game/latest/`,
        status: 'active',
        publish_version: 2,
        can_delete: true,
        artifact_frame_binding: {
          frame: { contentWindow: firstFrameWindow },
          artifactId: 'lesson-game',
          agentUid: 440,
          url: `${origin}/by-agent/440/lesson-game/latest/`,
        },
      },
      {
        id: 'report-board',
        agent_uid: '440',
        title: '分析看板',
        kind: 'html',
        url: `${origin}/by-agent/440/report-board/latest/`,
        status: 'active',
        publish_version: 1,
        can_delete: true,
      },
    ];
    api.getCloudArtifacts.mockResolvedValue({ artifacts });
    api.getAgents.mockResolvedValue({
      agents: [{
        uid: 440,
        username: 'artifact-agent',
        display_name: 'Artifact Agent',
        is_bot: true,
        cloud_artifacts_enabled: true,
      }],
    });

    await mountTopic(root, 'p2p_1_440', {
      cloudArtifactsRequest: { agentUid: 440, requestId: 1 },
    });
    await act(async () => {
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(legacyAppsButton(container));
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="预览 课堂小游戏"]'));
      await flushPromises();
    });

    await act(async () => {
      typeDraft(container.querySelector('textarea.v3-composer-input'), '把这里改一下');
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="发送"]'));
      await Promise.resolve();
    });
    expect(respondToFirstSnapshot).toEqual(expect.any(Function));

    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="返回云文件"]'));
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="预览 分析看板"]'));
      await flushPromises();
    });
    await act(async () => {
      respondToFirstSnapshot();
      await flushPromises();
    });

    expect(api.sendMessage).toHaveBeenCalledWith('p2p_1_440', expect.objectContaining({ content: '把这里改一下', client_msg_id: expect.any(String) }), undefined);
  });

  it('drops an in-flight Artifact snapshot when another topic uses the same Agent', async () => {
    const origin = 'https://artifacts.example.test';
    let respondToSnapshot = null;
    const frameWindow = {
      postMessage(message) {
        respondToSnapshot = () => {
          const event = new Event('message');
          Object.defineProperties(event, {
            source: { value: frameWindow },
            origin: { value: origin },
            data: {
              value: {
                type: 'catsco.artifact.context.response.v1',
                request_id: message.request_id,
                context: {
                  contract_version: 'catsco.artifact-page-context.v1',
                  observed_at: '2026-08-10T12:00:00Z',
                  selected_text: '旧 topic 的页面状态',
                },
              },
            },
          });
          window.dispatchEvent(event);
        };
      },
    };
    const artifact = {
      id: 'lesson-game',
      agent_uid: '440',
      title: '课堂小游戏',
      kind: 'html',
      url: `${origin}/by-agent/440/lesson-game/latest/`,
      status: 'active',
      publish_version: 2,
      can_delete: true,
      artifact_frame_binding: {
        frame: { contentWindow: frameWindow },
        artifactId: 'lesson-game',
        agentUid: 440,
        url: `${origin}/by-agent/440/lesson-game/latest/`,
      },
    };
    api.getCloudArtifacts.mockResolvedValue({ artifacts: [artifact] });
    api.getAgents.mockResolvedValue({
      agents: [{
        uid: 440,
        username: 'artifact-agent',
        display_name: 'Artifact Agent',
        is_bot: true,
        cloud_artifacts_enabled: true,
      }],
    });
    api.getGroupInfo.mockImplementation((groupId) => Promise.resolve({
      group: { id: groupId, name: `Artifact topic ${groupId}`, kind: 'agent_task', is_agent_task: true },
      members: [
        { user_id: 1, display_name: 'Me', is_bot: false },
        { user_id: 440, display_name: 'Artifact Agent', is_bot: true },
      ],
    }));

    const cloudArtifactsRequest = { agentUid: 440, requestId: 1 };
    let switchTopic = null;
    function SnapshotResponder({ enabled }) {
      React.useLayoutEffect(() => {
        if (enabled) respondToSnapshot?.();
      }, [enabled]);
      return null;
    }
    function TopicHarness() {
      const [current, setCurrent] = React.useState({ topic: 'grp_91', groupId: 91 });
      switchTopic = () => setCurrent({ topic: 'grp_92', groupId: 92 });
      return (
        <>
          <MessagesView
            topic={current.topic}
            topicName={current.topic}
            user={user}
            isGroup
            groupId={current.groupId}
            topicAvatarUrl=""
            onTopicUpdated={vi.fn()}
            cloudArtifactsRequest={cloudArtifactsRequest}
          />
          <SnapshotResponder enabled={current.topic === 'grp_92'} />
        </>
      );
    }

    await act(async () => {
      root.render(<TopicHarness />);
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(legacyAppsButton(container));
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="预览 课堂小游戏"]'));
      await flushPromises();
    });
    await act(async () => {
      typeDraft(container.querySelector('textarea.v3-composer-input'), '分析这些');
      await flushPromises();
    });
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="发送"]'));
      await Promise.resolve();
    });
    expect(respondToSnapshot).toEqual(expect.any(Function));

    await act(async () => {
      switchTopic();
      await flushPromises();
    });

    expect(api.sendMessage).toHaveBeenCalledWith('grp_91', expect.objectContaining({ content: '分析这些', client_msg_id: expect.any(String) }), undefined);
  });

  it('restores loaded history files and scroll position after previewing an older file', async () => {
    const historicalFile = {
      id: '820:0',
      name: '期末学情报告.pdf',
      url: '/uploads/files/term-report.pdf',
      mime_type: 'application/pdf',
      size: 728341,
      topic_name: '期末材料',
    };
    const newerFile = { ...historicalFile, id: '900:0', name: '最近上传的文件.pdf' };
    api.getTopicFiles
      .mockResolvedValueOnce({ files: [newerFile], has_more: true, next_before_id: 900 })
      .mockResolvedValueOnce({ files: [historicalFile], has_more: false, next_before_id: 0 });

    await mountTopic(root, 'p2p_1_440', {
      cloudArtifactsRequest: { agentUid: 440, requestId: 1 },
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.getTopicFiles).toHaveBeenCalledWith('p2p_1_440', {
      beforeId: 0,
      limit: 40,
    });
    expect(api.getAgentFiles).not.toHaveBeenCalled();
    const listBody = container.querySelector('.cloud-artifacts-body');
    const listShell = listBody.closest('.v3-file-preview-shell');
    await act(async () => {
      container.querySelector('.cloud-artifacts-load-more').click();
    });
    listBody.scrollTop = 180;
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="预览文件 期末学情报告.pdf"]'));
      await Promise.resolve();
    });

    expect(listShell.style.display).toBe('none');
    expect(listShell.hasAttribute('inert')).toBe(true);
    const preview = container.querySelector('.mock-file-preview');
    expect(preview?.textContent).toContain('期末学情报告.pdf');
    expect(preview?.getAttribute('data-url')).toBe(historicalFile.url);

    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="返回云文件"]'));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.querySelector('.cloud-artifacts-body')).toBe(listBody);
    expect(listBody.scrollTop).toBe(180);
    expect(listShell.style.display).toBe('');
    expect(listShell.hasAttribute('inert')).toBe(false);
    expect(listBody.textContent).toContain(historicalFile.name);
    expect(listBody.textContent).toContain(newerFile.name);
    expect([...container.querySelectorAll('button[role="tab"]')]
      .find((button) => button.textContent === '文件')
      ?.getAttribute('aria-selected')).toBe('true');
    expect(api.getTopicFiles).toHaveBeenCalledTimes(2);
    expect(api.getTopicFiles).toHaveBeenLastCalledWith('p2p_1_440', { beforeId: 900, limit: 40 });
    expect(api.getAgentFiles).not.toHaveBeenCalled();
  });

  it('scopes the file panel request to the current group conversation', async () => {
    await mountTopic(root, 'grp_80', {
      isGroup: true,
      groupId: 80,
      cloudArtifactsRequest: { agentUid: 440, requestId: 1 },
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.getTopicFiles).toHaveBeenCalledWith('grp_80', {
      beforeId: 0,
      limit: 40,
    });
    expect(api.getAgentFiles).not.toHaveBeenCalled();
  });

  it('opens conversation files without an Agent and hides the results tab', async () => {
    await mountTopic(root, 'p2p_1_2', {
      cloudArtifactsRequest: { agentUid: 0, requestId: 1 },
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.getTopicFiles).toHaveBeenCalledWith('p2p_1_2', {
      beforeId: 0,
      limit: 40,
    });
    expect(container.querySelector('.cloud-artifacts-panel')).not.toBeNull();
    expect(container.querySelector('.cloud-artifacts-header h2')?.textContent).toBe('文件');
    expect(container.querySelector('[role="tablist"]')).toBeNull();
    expect(api.getCloudArtifacts).not.toHaveBeenCalled();
  });

  it('keeps a normal text paste in the composer without starting an upload', async () => {
    await mountTopic(root, 'p2p_1_2');
    const textarea = container.querySelector('textarea.v3-composer-input');

    const pasteEvent = pasteInto(textarea, { text: '这是普通长度的粘贴内容。' });
    await act(async () => {
      await flushPromises();
    });

    expect(pasteEvent.defaultPrevented).toBe(false);
    expect(api.uploadFile).not.toHaveBeenCalled();
  });

  it('turns a long text paste into a Markdown attachment and sends it through the file message path', async () => {
    api.uploadFile.mockImplementationOnce(async (file) => ({
      file_key: `long-paste/${file.name}`,
      url: `/uploads/files/${file.name}`,
      name: file.name,
      size: file.size,
      mime_type: file.type,
    }));
    await mountTopic(root, 'p2p_1_2');
    const textarea = container.querySelector('textarea.v3-composer-input');
    const pastedText = `产品需求说明\n\n${'这是一段需要作为文档发送的详细内容。'.repeat(260)}`;

    let pasteEvent;
    await act(async () => {
      pasteEvent = pasteInto(textarea, { text: pastedText });
      await flushPromises();
    });

    expect(pasteEvent.defaultPrevented).toBe(true);
    expect(textarea.value).toBe('');
    expect(api.uploadFile).toHaveBeenCalledTimes(1);
    const [uploadedFile, requestedType] = api.uploadFile.mock.calls[0];
    expect(requestedType).toBe('file');
    expect(uploadedFile.name).toMatch(/^粘贴内容-\d{8}-\d{6}\.md$/u);
    expect(uploadedFile.type).toBe('text/markdown;charset=utf-8');
    expect(container.querySelector('.v3-composer-attachment-chip.is-file')?.textContent)
      .toContain(uploadedFile.name);
    expect(container.textContent).toContain('长文本已整理为文档');
    expect(container.querySelector('.v3-attachment-notice').textContent).toContain('长文本已整理为文档');

    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="发送"]'));
      await flushPromises();
    });

    const [, payload] = api.sendMessage.mock.calls.at(-1);
    expect(payload.type).toBe('text');
    expect(payload.content).toBe(`[文件] ${uploadedFile.name}`);
    expect(payload.content_blocks).toEqual([{
      type: 'file',
      payload: {
        file_key: `long-paste/${uploadedFile.name}`,
        url: `/uploads/files/${uploadedFile.name}`,
        name: uploadedFile.name,
        size: uploadedFile.size,
        mime_type: 'text/markdown;charset=utf-8',
      },
    }]);
  });

  it('restores the original long paste at the caret when document upload fails', async () => {
    api.uploadFile.mockRejectedValueOnce(new Error('network unavailable'));
    await mountTopic(root, 'p2p_1_2');
    const textarea = container.querySelector('textarea.v3-composer-input');
    const pastedText = '长文本'.repeat(1400);
    await act(async () => {
      typeDraft(textarea, '前后');
    });
    textarea.setSelectionRange(1, 1);

    await act(async () => {
      pasteInto(textarea, { text: pastedText });
      await flushPromises();
    });

    expect(textarea.value).toBe(`前${pastedText}后`);
    expect(container.querySelector('.v3-composer-attachment-chip')).toBeNull();
    expect(container.textContent).toContain('原文已恢复到输入框');
  });

  it('keeps clipboard files ahead of long clipboard text', async () => {
    const image = new File(['image'], 'clipboard.png', { type: 'image/png' });
    api.uploadFile.mockResolvedValueOnce({
      file_key: 'clipboard.png',
      url: '/uploads/images/clipboard.png',
      name: 'clipboard.png',
      size: image.size,
      mime_type: image.type,
    });
    await mountTopic(root, 'p2p_1_2');
    const textarea = container.querySelector('textarea.v3-composer-input');

    await act(async () => {
      pasteInto(textarea, { text: '不会被转换'.repeat(1000), files: [image] });
      await flushPromises();
    });

    expect(api.uploadFile).toHaveBeenCalledTimes(1);
    expect(api.uploadFile).toHaveBeenCalledWith(image, 'image');
    expect(container.querySelector('[aria-label="预览图片：clipboard.png"]')).not.toBeNull();
  });

  it('shows an inline error when an unsupported image is selected', async () => {
    await mountTopic(root, 'p2p_1_2');

    const input = container.querySelector('input[type="file"]');
    const invalidImage = new File(['<svg></svg>'], 'vector.svg', { type: 'image/svg+xml' });

    await act(async () => {
      Simulate.change(input, {
        target: {
          files: [invalidImage],
          value: 'C:\\fakepath\\vector.svg',
        },
      });
    });

    expect(api.uploadFile).not.toHaveBeenCalled();
    expect(container.textContent).toContain('当前仅支持 JPG、PNG、GIF、WebP 图片。');
  });

  it('shows upload progress then uses the attachment preview with an accessible success announcement', async () => {
    let finishUpload;
    api.uploadFile.mockReturnValueOnce(new Promise(resolve => { finishUpload = resolve; }));
    const uploadedImage = {
      file_key: '20260610_abc.jpg',
      url: '/uploads/images/20260610_abc.jpg',
      name: 'cat.jpg',
      size: 12,
      mime_type: 'image/jpeg',
    };

    await mountTopic(root, 'p2p_1_2');

    const input = container.querySelector('input[type="file"]');
    const image = new File(['hello'], 'cat.jpg', { type: 'image/jpeg' });

    await act(async () => {
      Simulate.change(input, {
        target: {
          files: [image],
          value: 'C:\\fakepath\\cat.jpg',
        },
      });
      await Promise.resolve();
    });

    expect(api.uploadFile).toHaveBeenCalledTimes(1);
    expect(api.uploadFile).toHaveBeenCalledWith(image, 'image');
    expect(container.querySelector('.v3-attachment-notice').textContent).toContain('正在上传 cat.jpg');
    await act(async () => {
      finishUpload(uploadedImage);
      await flushPromises();
    });
    expect(container.textContent).toContain('已添加图片：cat.jpg');
    expect(container.querySelector('.v3-attachment-notice')).toBeNull();
    expect(container.querySelector('.v3-composer-notices .oc-visually-hidden[role="status"]').textContent)
      .toContain('已添加图片：cat.jpg');
    expect(container.querySelector('[aria-label="预览图片：cat.jpg"]')).not.toBeNull();
    expect(container.querySelectorAll('.v3-composer-box .v3-composer-attachment-chip')).toHaveLength(1);
  });

  it.each(['retry', 'remove'])('isolates multi-file uploads and blocks partial sends until explicit %s', async action => {
    const topic = 'p2p_1_2';
    const composerQueueStore = createComposerQueueStore(1);
    const props = { composerQueueStore };
    const input = () => container.querySelector('textarea.v3-composer-input');
    const first = deferred();
    const second = deferred();
    const files = ['a.csv', 'b.csv'].map(name => new File(['a,b'], name, { type: 'text/csv' }));
    const remote = name => ({ name, file_key: name, url: '/uploads/files/' + name, size: 3 });
    api.uploadFile.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    if (action === 'retry') api.uploadFile.mockResolvedValueOnce(remote('b.csv'));
    await mountTopic(root, topic, props);
    await act(async () => typeDraft(input(), '对比这两份表格'));
    await act(async () => pasteInto(input(), { files }));
    expect(container.textContent).toContain('正在上传 a.csv');
    await mountTopic(root, 'p2p_1_3', props);
    await act(async () => { first.resolve(remote('a.csv')); await flushPromises(); });
    expect(api.uploadFile).toHaveBeenCalledTimes(2);
    expect(container.textContent).not.toContain('b.csv');
    await act(async () => { second.reject(new Error('413')); await flushPromises(); });
    expect(container.textContent).not.toContain('上传失败');
    expect(composerQueueStore.unsentTopics()).toEqual(new Set([topic]));
    expect(createComposerQueueStore(1).readRecovery(topic).failedFiles).toEqual([
      { name: 'b.csv', reason: '请重新选择文件' },
    ]);
    await mountTopic(root, topic, props);
    expect(container.textContent).toContain('b.csv');
    expect(container.querySelector('.v3-send').disabled).toBe(true);
    await act(async () => Simulate.keyDown(input(), { key: 'Enter' }));
    expect(api.sendMessage).not.toHaveBeenCalled();
    const label = action === 'retry' ? '重试上传' : '移除失败项';
    await act(async () => Simulate.click(container.querySelector(`button[aria-label="${label}"]`)));
    expect(composerQueueStore.unsentTopics().size).toBe(0);
    expect(createComposerQueueStore(1).unsentTopics().size).toBe(0);
    expect(container.querySelector('.v3-send').disabled).toBe(false);
    await act(async () => Simulate.keyDown(input(), { key: 'Enter' }));
    const body = JSON.stringify(api.sendMessage.mock.calls[0][1]);
    expect(body).toContain('a.csv');
    expect(body.includes('b.csv')).toBe(action === 'retry');
    expect(api.uploadFile.mock.calls.map(([file]) => file.name)).toEqual(
      action === 'retry' ? ['a.csv', 'b.csv', 'b.csv'] : ['a.csv', 'b.csv']);
  });

  it('continues a multi-image upload after one file fails and keeps successful images removable', async () => {
    api.uploadFile
      .mockRejectedValueOnce(new Error('first upload failed'))
      .mockResolvedValueOnce({
        file_key: '20260610_dog.jpg',
        url: '/uploads/images/20260610_dog.jpg',
        name: 'dog.jpg',
        size: 14,
        mime_type: 'image/jpeg',
      });

    await mountTopic(root, 'p2p_1_2');

    const input = container.querySelector('input[type="file"]');
    const firstImage = new File(['first'], 'cat.jpg', { type: 'image/jpeg' });
    const secondImage = new File(['second'], 'dog.jpg', { type: 'image/jpeg' });

    await act(async () => {
      Simulate.change(input, {
        target: {
          files: [firstImage, secondImage],
          value: 'C:\\fakepath\\dog.jpg',
        },
      });
      await flushPromises();
    });

    expect(api.uploadFile).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('已添加 1 个附件，另有 1 个上传失败');
    expect(container.querySelector('.v3-attachment-notice.v3-live-input-status-error').textContent)
      .toContain('已添加 1 个附件，另有 1 个上传失败');
    expect(container.querySelectorAll('.v3-composer-attachment-chip')).toHaveLength(1);
    expect(container.querySelector('.v3-composer-attachment-chip img')?.getAttribute('src'))
      .toBe('/uploads/images/20260610_dog.jpg');

    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="移除附件：dog.jpg"]'));
    });
    expect(container.querySelector('.v3-composer-attachment-chip')).toBeNull();
  });

  it('opens a single unrestricted multi-file picker from the simplified attachment menu', async () => {
    await mountTopic(root, 'p2p_1_2');
    const toggle = container.querySelector('button[aria-label="添加文件或图片"]');
    await act(async () => Simulate.click(toggle));

    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const actions = [...container.querySelectorAll('.v3-attachment-menu.is-open button')];
    expect(actions.map(button => button.textContent)).toEqual(['上传文件或图片', '从工作台选择', '手机扫码上传']);
    const inputs = container.querySelectorAll('input[type="file"]');
    expect(inputs).toHaveLength(1);
    expect(inputs[0].multiple).toBe(true);
    expect(inputs[0].hasAttribute('accept')).toBe(false);
    const openPicker = vi.spyOn(inputs[0], 'click');

    await act(async () => Simulate.click(actions[0]));

    expect(openPicker).toHaveBeenCalledTimes(1);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(api.createMobileUploadSession).not.toHaveBeenCalled();
    expect(api.getMobileUploadSession).not.toHaveBeenCalled();
  });

  it('uploads and sends mixed files and images using MIME type and extension fallback', async () => {
    const pdf = new File(['report'], 'report.pdf', { type: 'application/pdf' });
    const screenshot = new File(['screen'], 'screenshot', { type: 'image/png' });
    const photo = new File(['photo'], 'photo.JPG');
    const files = [pdf, screenshot, photo];
    for (const file of files) {
      api.uploadFile.mockResolvedValueOnce({
        name: file.name, file_key: file.name, size: file.size, mime_type: file.type,
        url: `/uploads/${file === pdf ? 'files' : 'images'}/${file.name}`,
      });
    }
    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      Simulate.change(container.querySelector('input[type="file"]'), { target: { files } });
      await flushPromises();
    });

    expect(api.uploadFile.mock.calls).toEqual([[pdf, 'file'], [screenshot, 'image'], [photo, 'image']]);
    expect(container.querySelectorAll('.v3-composer-attachment-chip')).toHaveLength(3);
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="发送"]'));
      await flushPromises();
    });
    const { content_blocks } = api.sendMessage.mock.calls[0][1];
    expect(content_blocks.map(block => [block.type, block.payload.file_key])).toEqual([
      ['file', 'report.pdf'], ['image', 'screenshot'], ['image', 'photo.JPG'],
    ]);
  });

  it('opens a phone upload QR dialog from the composer', async () => {
    await mountTopic(root, 'p2p_1_2');

    const phoneUploadButton = await openPhoneUploadFromComposer(container);
    expect(phoneUploadButton.getAttribute('data-tooltip')).toBe('手机扫码上传');
    expect(api.createMobileUploadSession).toHaveBeenCalledWith('p2p_1_2');
    expect(api.getMobileUploadSession).toHaveBeenCalledWith('abc123');
    expect(container.querySelector('.v3-phone-upload-link').textContent)
      .toBe(`${window.location.origin}/mobile-upload/abc123`);
  });

  it('closes the phone upload dialog with Escape or a backdrop press', async () => {
    await mountTopic(root, 'p2p_1_2');
    await openPhoneUploadFromComposer(container);

    expect(container.querySelector('.v3-phone-upload-backdrop')).not.toBeNull();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await Promise.resolve();
    });
    expect(container.querySelector('.v3-phone-upload-backdrop')).toBeNull();

    await openPhoneUploadFromComposer(container);
    expect(api.createMobileUploadSession).toHaveBeenCalledTimes(1);
    const backdrop = container.querySelector('.v3-phone-upload-backdrop');
    expect(backdrop).not.toBeNull();
    await act(async () => {
      Simulate.mouseDown(backdrop);
      await Promise.resolve();
    });
    expect(container.querySelector('.v3-phone-upload-backdrop')).toBeNull();
  });

  it('uses an absolute phone upload URL without prefixing the browser origin', async () => {
    api.createMobileUploadSession.mockResolvedValueOnce({
      session_id: 'lan123',
      upload_url: 'https://app.example.test/mobile-upload/lan123',
      api_upload_url: '/api/mobile-upload/sessions/lan123/files',
    });

    await mountTopic(root, 'p2p_1_2');
    await openPhoneUploadFromComposer(container);

    expect(container.querySelector('.v3-phone-upload-link').textContent)
      .toBe('https://app.example.test/mobile-upload/lan123');
  });

  it('keeps syncing phone uploads after the QR dialog is closed', async () => {
    vi.useFakeTimers();
    api.createMobileUploadSession.mockResolvedValueOnce({
      session_id: 'sync-after-close',
      upload_url: '/mobile-upload/sync-after-close',
      api_upload_url: '/api/mobile-upload/sessions/sync-after-close/files',
    });
    api.getMobileUploadSession
      .mockResolvedValueOnce({ session_id: 'sync-after-close', files: [] })
      .mockResolvedValueOnce({
        session_id: 'sync-after-close',
        files: Array.from({ length: 8 }, (_, index) => ({
          file_key: `image-${index + 1}.jpg`,
          url: `/uploads/images/image-${index + 1}.jpg`,
          name: `image-${index + 1}.jpg`,
          size: 1024,
          type: 'image',
          mime_type: 'image/jpeg',
        })),
      })
      .mockResolvedValueOnce({
        session_id: 'sync-after-close',
        files: Array.from({ length: 9 }, (_, index) => ({
          file_key: `image-${index + 1}.jpg`,
          url: `/uploads/images/image-${index + 1}.jpg`,
          name: `image-${index + 1}.jpg`,
          size: 1024,
          type: 'image',
          mime_type: 'image/jpeg',
        })),
      });

    await mountTopic(root, 'p2p_1_2');
    await openPhoneUploadFromComposer(container);
    expect(api.getMobileUploadSession).toHaveBeenCalledWith('sync-after-close');

    await act(async () => {
      vi.advanceTimersByTime(2000);
      await Promise.resolve();
    });

    expect(container.textContent).toContain('手机已上传 8 个附件');
    expect(container.querySelector('.v3-attachment-notice')).toBeNull();
    expect(container.querySelector('.v3-composer-notices .oc-visually-hidden[role="status"]').textContent)
      .toContain('手机已上传 8 个附件');
    expect(container.querySelector('.v3-composer-attachments')).toBeNull();

    await act(async () => Simulate.click(container.querySelector('button[aria-label="关闭手机上传"]')));
    expect(container.querySelector('.v3-phone-upload-backdrop')).toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(2000);
      await Promise.resolve();
    });

    expect(container.textContent).toContain('手机已上传 9 个附件');
    expect(container.querySelectorAll('.v3-composer-attachment-chip')).toHaveLength(9);
    vi.useRealTimers();
  });

  it('opens an empty bot conversation without a sample task and allows immediate input', async () => {
    mockAgentPeer();
    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises();
    });

    expect(container.textContent).not.toContain('试一个文件任务');
    expect(container.querySelector('.cc-tutorial-empty')).toBeNull();
    const input = container.querySelector('textarea.v3-composer-input');
    expect(input.placeholder).toBe('输入指令，我帮您完成');
    await act(async () => typeDraft(input, '开始工作'));
    expect(input.value).toBe('开始工作');
  });

  it('clears loading without inserting an empty history header or sample tasks', async () => {
    mockAgentPeer();
    let resolveHistory;
    api.getMessages.mockImplementationOnce(() => new Promise((resolve) => {
      resolveHistory = resolve;
    }));

    await act(async () => {
      renderTopic(root, 'p2p_1_2');
      await Promise.resolve();
    });

    expect(container.querySelector('.cc-tutorial-empty')).toBeNull();
    const loadingState = container.querySelector('.cc-history-loading');
    expect(loadingState?.getAttribute('role')).toBe('status');
    expect(loadingState?.textContent).toContain('正在读取对话');
    expect(loadingState?.querySelectorAll('.cc-history-loading-bubble')).toHaveLength(3);
    expect(loadingState?.parentElement).toBe(container.querySelector('.v3-timeline'));
    expect(container.querySelector('.v3-timeline-inner .cc-history-loading')).toBeNull();
    expect(container.querySelector('.v3-timeline.is-history-loading')).not.toBeNull();
    expect(container.querySelector('.v3-date-divider')).toBeNull();

    await act(async () => {
      resolveHistory({ messages: [] });
      await flushPromises();
    });

    expect(container.querySelector('.cc-tutorial-empty')).toBeNull();
    expect(container.querySelector('.cc-history-loading')).toBeNull();
    expect(container.querySelector('.v3-timeline.is-history-loading')).toBeNull();
    expect(container.querySelector('.v3-date-divider')).toBeNull();

    await act(async () => wsHandler({ data: {
      topic: 'p2p_1_2', from: 'usr2', seq: 1, type: 'text', content: '收到第一条消息',
    } }));
    expect(container.querySelector('.v3-date-divider')?.textContent).toBe('聊天记录');
    expect(container.querySelector('[data-message-content="收到第一条消息"]')).not.toBeNull();
  });

  it('shows an actionable state when initial history loading fails', async () => {
    api.getMessages.mockRejectedValueOnce(new Error('network unavailable'));

    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises();
    });

    expect(container.textContent).toContain('暂时无法获取聊天记录');
    const retryButton = Array.from(container.querySelectorAll('button'))
      .find((button) => button.textContent.includes('重新加载'));
    expect(retryButton).not.toBeNull();

    await act(async () => {
      Simulate.click(retryButton);
      await flushPromises();
    });

    expect(container.textContent).not.toContain('暂时无法获取聊天记录');
  });

  it('uses a stable before cursor when loading older history', async () => {
    const latest = Array.from({ length: 50 }, (_, index) => ({
      id: 101 + index,
      seq_id: 101 + index,
      topic_id: 'p2p_1_2',
      from_uid: index % 2 === 0 ? 1 : 2,
      type: 'text',
      content: `latest-${index}`,
    }));
    api.getMessages.mockImplementation((topic, limit, offset, latestPage, beforeId) => {
      if (limit === 500) {
        return Promise.resolve({ messages: [], has_more: false, next_before_id: 0 });
      }
      if (beforeId === 101) {
        return Promise.resolve({
        messages: [{ id: 100, seq_id: 100, topic_id: 'p2p_1_2', from_uid: 2, type: 'text', content: 'older' }],
        has_more: false,
        next_before_id: 100,
      });
      }
      return Promise.resolve({ messages: latest, has_more: true, next_before_id: 101 });
    });

    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises();
    });

    expect(api.getMessages).toHaveBeenCalledWith(
      'p2p_1_2',
      50,
      0,
      true,
      0,
      expect.objectContaining({ signal: expect.any(AbortSignal), timeoutMs: 15000 }),
    );
    expect(api.getMessages).toHaveBeenCalledWith(
      'p2p_1_2',
      50,
      50,
      true,
      101,
      expect.objectContaining({ signal: expect.any(AbortSignal), timeoutMs: 15000 }),
    );
    expect(container.querySelector('[data-message-content="older"]')).not.toBeNull();
  });

  async function mountTallHistory(messages, hasMore = true) {
    const initial = deferred();
    api.getMessages.mockReturnValueOnce(initial.promise);
    await mountTopic(root, 'p2p_1_2');
    const timeline = container.querySelector('.v3-timeline');
    Object.defineProperties(timeline, {
      scrollHeight: { configurable: true, value: 2000 },
      clientHeight: { configurable: true, value: 500 },
    });
    timeline.scrollTop = 1500;
    await act(async () => {
      initial.resolve({ messages, has_more: hasMore, next_before_id: 100 });
      await flushPromises();
    });
    api.getMessages.mockClear();
    return timeline;
  }

  const galleryMessage = (id) => ({ id, seq_id: id, from_uid: 2, type: 'image',
    content_blocks: [{ type: 'image', payload: { url: `/image-${id}.png`, name: `image-${id}.png` } }] });

  it('preserves expanded execution steps and message DOM when older history is prepended', async () => {
    const timeline = await mountTallHistory([
      { id: 100, from_uid: 1, type: 'text', content: 'newer question' },
      { id: 101, from_uid: 2, type: 'thinking', content: 'work already inspected' },
      { id: 102, from_uid: 2, type: 'text', content: 'finished answer' },
    ]);
    const working = container.querySelector('[data-working-only="true"]');
    const answer = container.querySelector('[data-message-id="102"]');
    await act(async () => Simulate.click(working.querySelector('.mock-toggle-working')));
    expect(working.dataset.workingExpanded).toBe('true');
    api.getMessages.mockResolvedValueOnce({ messages: [{ id: 99, from_uid: 1, type: 'text', content: 'older question' }], has_more: false });
    await act(async () => {
      timeline.scrollTop = 0;
      Simulate.scroll(timeline);
      await flushPromises();
    });
    expect(container.querySelector('[data-message-id="99"]')).not.toBeNull();
    expect(container.querySelector('[data-working-only="true"]')).toBe(working);
    expect(working.dataset.workingExpanded).toBe('true');
    expect(container.querySelector('[data-message-id="102"]')).toBe(answer);
  });

  it('opens an image without fetching history, then pages only the gallery at its previous boundary', async () => {
    await mountTallHistory([galleryMessage(100), galleryMessage(101)]);
    await act(async () => Simulate.click(container.querySelector('.mock-open-image')));
    expect(api.getMessages).not.toHaveBeenCalled();
    api.getMessages.mockResolvedValueOnce({ messages: [galleryMessage(90)], has_more: true, next_before_id: 90 });
    await act(async () => {
      Simulate.click(document.querySelector('[aria-label="上一张图片"]'));
      await flushPromises();
    });
    expect(api.getMessages).toHaveBeenCalledTimes(1);
    expect(document.querySelector('.oc-rich-image-preview-media').getAttribute('src')).toBe('/image-90.png');
    expect(container.querySelector('[data-message-id="90"]')).toBeNull();
    await act(async () => Simulate.click(document.querySelector('[aria-label="下一张图片"]')));
    expect(document.querySelector('.oc-rich-image-preview-media').getAttribute('src')).toBe('/image-100.png');
    expect(api.getMessages).toHaveBeenCalledTimes(1);
  });

  it('retains the working group identity when an older page extends the same execution group', async () => {
    const timeline = await mountTallHistory([
      { id: 100, from_uid: 2, type: 'thinking', content: 'later part of the same work' },
      { id: 101, from_uid: 2, type: 'text', content: 'finished answer' },
    ]);
    const working = container.querySelector('[data-working-only="true"]');
    await act(async () => Simulate.click(working.querySelector('.mock-toggle-working')));
    api.getMessages.mockResolvedValueOnce({ messages: [{ id: 99, from_uid: 2, type: 'thinking', content: 'earlier step' }], has_more: false });
    await act(async () => { timeline.scrollTop = 0; Simulate.scroll(timeline); await flushPromises(); });
    expect(container.querySelector('[data-working-only="true"]')).toBe(working);
    expect(working.dataset.workingExpanded).toBe('true');
    expect(working.dataset.workingMessageIds).toBe('99,100');
  });

  it.each(['close', 'topic'])('cancels gallery history on %s and ignores a late response', async (action) => {
    await mountTallHistory([galleryMessage(100)]);
    await act(async () => Simulate.click(container.querySelector('.mock-open-image')));
    const pending = deferred();
    api.getMessages.mockReturnValueOnce(pending.promise);
    await act(async () => Simulate.click(document.querySelector('[aria-label="上一张图片"]')));
    const signal = api.getMessages.mock.calls[0][5].signal;
    expect(signal.aborted).toBe(false);
    if (action === 'close') {
      await act(async () => Simulate.click(document.querySelector('[aria-label="关闭图片预览"]')));
    } else {
      await mountTopic(root, 'p2p_1_3');
    }
    expect(signal.aborted).toBe(true);
    await act(async () => { pending.resolve({ messages: [galleryMessage(90)], has_more: true, next_before_id: 90 }); await flushPromises(); });
    expect(document.querySelector('.oc-rich-image-gallery-preview')).toBeNull();
    expect(container.querySelector('[data-message-id="90"]')).toBeNull();
  });

  it('does not steal gallery navigation when an older-page response arrives later', async () => {
    await mountTallHistory([galleryMessage(100), galleryMessage(101)]);
    await act(async () => Simulate.click(container.querySelector('.mock-open-image')));
    const pending = deferred();
    api.getMessages.mockReturnValueOnce(pending.promise);
    await act(async () => Simulate.click(document.querySelector('[aria-label="上一张图片"]')));
    await act(async () => Simulate.click(document.querySelector('[aria-label="下一张图片"]')));
    expect(document.querySelector('.oc-rich-image-preview-media').getAttribute('src')).toBe('/image-101.png');
    await act(async () => { pending.resolve({ messages: [galleryMessage(90)], has_more: false }); await flushPromises(); });
    expect(document.querySelector('.oc-rich-image-preview-media').getAttribute('src')).toBe('/image-101.png');
  });

  it('does not scan another gallery page automatically when a page has no images', async () => {
    await mountTallHistory([galleryMessage(100)]);
    await act(async () => Simulate.click(container.querySelector('.mock-open-image')));
    api.getMessages.mockResolvedValueOnce({ messages: [{ id: 90, from_uid: 2, type: 'text', content: 'no image' }], has_more: true, next_before_id: 90 });
    await act(async () => { Simulate.click(document.querySelector('[aria-label="上一张图片"]')); await flushPromises(); });
    expect(api.getMessages).toHaveBeenCalledTimes(1);
    expect(document.querySelector('.oc-rich-image-gallery-status').textContent).toContain('可再次点击上一张');
    expect(container.querySelector('[data-message-id="90"]')).toBeNull();
  });

  it('updates working visibility in the active conversation on local and cross-tab preference changes', async () => {
    await mountTallHistory([{ id: 100, from_uid: 1, type: 'text', content: 'question' },
      { id: 101, from_uid: 2, type: 'thinking', content: 'thinking' }], false);
    expect(container.querySelector('[data-working-only="true"]')).not.toBeNull();
    await act(async () => { localStorage.setItem('cc_show_thinking', 'false'); window.dispatchEvent(new Event('cc:show-thinking-changed')); });
    expect(container.querySelector('[data-working-only="true"]')).toBeNull();
    await act(async () => { localStorage.setItem('cc_show_thinking', 'true'); window.dispatchEvent(new StorageEvent('storage', { key: 'cc_show_thinking', newValue: 'true' })); });
    expect(container.querySelector('[data-working-only="true"]')).not.toBeNull();
    expect(api.getMessages).not.toHaveBeenCalled();
  });

  it('shows a specific retry state when history loading times out', async () => {
    const timeoutError = new Error('timeout');
    timeoutError.code = 'REQUEST_TIMEOUT';
    api.getMessages.mockRejectedValueOnce(timeoutError);

    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises();
    });

    expect(container.textContent).toContain('获取聊天记录超时，请重试');
    expect(Array.from(container.querySelectorAll('button'))
      .some((button) => button.textContent.includes('重新加载'))).toBe(true);
  });

  it('classifies a gateway failure while loading older history', async () => {
    const latest = Array.from({ length: 50 }, (_, index) => ({
      id: 101 + index,
      seq_id: 101 + index,
      topic_id: 'p2p_1_2',
      from_uid: index % 2 === 0 ? 1 : 2,
      type: 'text',
      content: `latest-${index}`,
    }));
    const unavailable = Object.assign(new Error('bad gateway'), { status: 502 });
    api.getMessages
      .mockResolvedValueOnce({ messages: latest, has_more: true, next_before_id: 101 })
      .mockRejectedValueOnce(unavailable);

    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises(16);
    });

    expect(container.textContent).toContain('服务暂时不可用。');
    expect(container.textContent).not.toContain('更早的聊天记录加载失败。');
  });

  it('cancels the previous topic history request when switching topics', async () => {
    const firstHistory = deferred();
    let firstOptions;
    api.getMessages
      .mockImplementationOnce((topic, limit, offset, latest, beforeId, options) => {
        firstOptions = options;
        return firstHistory.promise;
      })
      .mockResolvedValueOnce({
        messages: [{ id: 2, topic_id: 'p2p_1_3', from_uid: 3, type: 'text', content: 'topic B' }],
        has_more: false,
      });

    await mountTopic(root, 'p2p_1_2');
    expect(firstOptions.signal.aborted).toBe(false);

    await mountTopic(root, 'p2p_1_3');
    await act(async () => {
      await flushPromises();
    });

    expect(firstOptions.signal.aborted).toBe(true);
    expect(container.querySelector('[data-message-content="topic B"]')).not.toBeNull();
    expect(container.textContent).not.toContain('暂时无法获取聊天记录');
  });

  it('cancels an in-flight question index request when switching topics', async () => {
    const initialHistory = deferred();
    const questionIndex = deferred();
    let questionIndexOptions;
    api.getMessages
      .mockImplementationOnce(() => initialHistory.promise)
      .mockImplementationOnce((topic, limit, offset, latest, beforeId, options) => {
        questionIndexOptions = options;
        return questionIndex.promise;
      })
      .mockResolvedValueOnce({
        messages: [{ id: 200, topic_id: 'p2p_1_3', from_uid: 3, type: 'text', content: 'topic B' }],
        has_more: false,
      });

    await mountTopic(root, 'p2p_1_2');
    const timeline = container.querySelector('.v3-timeline');
    Object.defineProperty(timeline, 'scrollHeight', { configurable: true, value: 1000 });
    Object.defineProperty(timeline, 'clientHeight', { configurable: true, value: 500 });
    timeline.scrollTop = 500;
    await act(async () => {
      initialHistory.resolve({
        messages: [{
          id: 100,
          seq_id: 100,
          topic_id: 'p2p_1_2',
          from_uid: 1,
          type: 'text',
          content: 'latest question',
        }],
        has_more: true,
        next_before_id: 100,
      });
      await flushPromises();
    });
    const navigator = container.querySelector('.cc-question-navigator');
    expect(navigator).not.toBeNull();

    await act(async () => {
      Simulate.mouseEnter(navigator);
      await Promise.resolve();
    });
    expect(questionIndexOptions.signal.aborted).toBe(false);

    await mountTopic(root, 'p2p_1_3');
    await act(async () => {
      await flushPromises();
    });
    expect(questionIndexOptions.signal.aborted).toBe(true);
    expect(container.querySelector('[data-message-content="topic B"]')).not.toBeNull();
  });

  it('loads past tall working-only pages until ordinary chat content appears', async () => {
    const initialHistory = deferred();
    const workingPage = (id) => ({
      messages: [{
        id,
        seq_id: id,
        topic_id: 'p2p_1_2',
        from_uid: 2,
        type: 'tool_result',
        content: `working-${id}`,
      }],
      has_more: true,
      next_before_id: id,
    });
    api.getMessages
      .mockImplementationOnce(() => initialHistory.promise)
      .mockResolvedValueOnce(workingPage(98))
      .mockResolvedValueOnce(workingPage(97))
      .mockResolvedValueOnce({
        messages: [{
          id: 96,
          seq_id: 96,
          topic_id: 'p2p_1_2',
          from_uid: 1,
          type: 'text',
          content: 'ordinary question',
        }],
        has_more: true,
        next_before_id: 96,
      });

    await mountTopic(root, 'p2p_1_2');
    const timeline = container.querySelector('.v3-timeline');
    Object.defineProperty(timeline, 'scrollHeight', { configurable: true, value: 1200 });
    Object.defineProperty(timeline, 'clientHeight', { configurable: true, value: 500 });
    timeline.scrollTop = 500;

    await act(async () => {
      initialHistory.resolve(workingPage(99));
      await flushPromises(24);
    });

    expect(api.getMessages).toHaveBeenCalledTimes(4);
    expect(container.querySelector('[data-message-content="ordinary question"]')).not.toBeNull();
  });

  it('caps automatic history loading and lets the user continue explicitly', async () => {
    const initialHistory = deferred();
    let page = 100;
    api.getMessages.mockImplementation(() => Promise.resolve({
      messages: [{
        id: page,
        seq_id: page--,
        topic_id: 'p2p_1_2',
        from_uid: 2,
        type: 'tool_result',
        content: 'working only',
      }],
      has_more: true,
      next_before_id: page,
    }));
    api.getMessages.mockImplementationOnce(() => initialHistory.promise);

    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      initialHistory.resolve({
        messages: [{
          id: page,
          seq_id: page--,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          type: 'tool_result',
          content: 'latest working',
        }],
        has_more: true,
        next_before_id: page,
      });
      await flushPromises(40);
    });

    expect(api.getMessages).toHaveBeenCalledTimes(7);
    expect(container.textContent).toContain('已暂停自动加载');
    const continueButton = Array.from(container.querySelectorAll('button'))
      .find((button) => button.textContent.includes('继续加载'));
    expect(continueButton).not.toBeNull();

    await act(async () => {
      Simulate.click(continueButton);
      await flushPromises(40);
    });
    expect(api.getMessages).toHaveBeenCalledTimes(14);
    expect(container.textContent).toContain('已暂停自动加载');
  });

  it('keeps explicitly continued older history instead of trimming it back to the live window', async () => {
    let nextId = 1500;
    api.getMessages.mockImplementation(() => {
      const messages = Array.from({ length: 50 }, () => {
        const id = nextId--;
        return {
          id,
          seq_id: id,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          type: 'tool_result',
          content: `working-${id}`,
          created_at: '2026-07-30T12:00:00Z',
        };
      });
      return Promise.resolve({
        messages,
        has_more: true,
        next_before_id: messages[0].id,
      });
    });

    await mountTopic(root, 'p2p_1_2');
    await act(async () => { await flushPromises(40); });
    expect(api.getMessages).toHaveBeenCalledTimes(7);
    expect(Number(container.querySelector('[data-working-only="true"]').dataset.workingCount)).toBe(350);

    const continueButton = Array.from(container.querySelectorAll('button'))
      .find((button) => button.textContent.includes('继续加载'));
    await act(async () => {
      Simulate.click(continueButton);
      await flushPromises(60);
    });

    expect(api.getMessages).toHaveBeenCalledTimes(14);
    expect(Number(container.querySelector('[data-working-only="true"]').dataset.workingCount)).toBe(700);
    expect(container.textContent).toContain('已暂停自动加载');

    await act(async () => {
      wsHandler({
        data: {
          topic: 'p2p_1_2',
          from: 'usr2',
          seq_id: 2000,
          type: 'tool_result',
          content: 'live-working',
          created_at: '2026-07-30T12:00:00Z',
        },
      });
      await flushPromises(10);
    });
    expect(Number(container.querySelector('[data-working-only="true"]').dataset.workingCount)).toBe(701);
  });

  it('shows cached history immediately when returning to a topic', async () => {
    const refreshed = deferred();
    api.getMessages
      .mockResolvedValueOnce({
        messages: [{ id: 1, topic_id: 'p2p_1_2', from_uid: 2, type: 'text', content: 'cached topic A' }],
        has_more: false,
      })
      .mockResolvedValueOnce({
        messages: [{ id: 2, topic_id: 'p2p_1_3', from_uid: 3, type: 'text', content: 'topic B' }],
        has_more: false,
      })
      .mockImplementationOnce(() => refreshed.promise);

    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises();
    });
    await mountTopic(root, 'p2p_1_3');
    await act(async () => {
      await flushPromises();
    });

    await act(async () => {
      renderTopic(root, 'p2p_1_2');
      await Promise.resolve();
    });

    expect(container.querySelector('[data-message-content="cached topic A"]')).not.toBeNull();
    expect(container.textContent).not.toContain('正在加载聊天记录');

    await act(async () => {
      refreshed.resolve({
        messages: [{ id: 3, topic_id: 'p2p_1_2', from_uid: 2, type: 'text', content: 'fresh topic A' }],
        has_more: false,
      });
      await flushPromises();
    });
    expect(container.querySelector('[data-message-content="fresh topic A"]')).not.toBeNull();
  });

  it('keeps cached history and identifies it when the service is unavailable', async () => {
    const unavailable = Object.assign(new Error('bad gateway'), { status: 502 });
    api.getMessages
      .mockResolvedValueOnce({
        messages: [{ id: 1, topic_id: 'p2p_1_2', from_uid: 2, type: 'text', content: 'cached topic A' }],
        has_more: false,
      })
      .mockResolvedValueOnce({
        messages: [{ id: 2, topic_id: 'p2p_1_3', from_uid: 3, type: 'text', content: 'topic B' }],
        has_more: false,
      })
      .mockRejectedValueOnce(unavailable);

    await mountTopic(root, 'p2p_1_2');
    await act(async () => { await flushPromises(); });
    await mountTopic(root, 'p2p_1_3');
    await act(async () => { await flushPromises(); });
    await mountTopic(root, 'p2p_1_2');
    await act(async () => { await flushPromises(); });

    expect(container.querySelector('[data-message-content="cached topic A"]')).not.toBeNull();
    expect(container.textContent).toContain('服务暂时不可用。当前显示');
    expect(container.textContent).toContain('加载的聊天记录');
    expect(container.textContent).not.toContain('后端');
  });

  it('treats a previously loaded empty conversation as a cached result', async () => {
    const unavailable = Object.assign(new Error('bad gateway'), { status: 502 });
    api.getMessages
      .mockResolvedValueOnce({ messages: [], has_more: false })
      .mockResolvedValueOnce({
        messages: [{ id: 2, topic_id: 'p2p_1_3', from_uid: 3, type: 'text', content: 'topic B' }],
        has_more: false,
      })
      .mockRejectedValueOnce(unavailable);

    await mountTopic(root, 'p2p_1_2');
    await act(async () => { await flushPromises(); });
    await mountTopic(root, 'p2p_1_3');
    await act(async () => { await flushPromises(); });
    await mountTopic(root, 'p2p_1_2');
    await act(async () => { await flushPromises(); });

    expect(container.textContent).toContain('服务暂时不可用。当前显示');
    expect(container.textContent).toContain('加载的聊天记录');
    expect(container.textContent).not.toContain('暂时无法获取聊天记录');
  });

  it('resumes older history loading after a cached topic refresh finishes at the top', async () => {
    const initialTopicA = deferred();
    const refreshedTopicA = deferred();
    const latest = Array.from({ length: 50 }, (_, index) => ({
      id: 101 + index,
      seq_id: 101 + index,
      topic_id: 'p2p_1_2',
      from_uid: index % 2 === 0 ? 1 : 2,
      type: 'text',
      content: `latest-${index}`,
    }));
    let topicALatestRequests = 0;
    api.getMessages.mockImplementation((topic, limit, offset, latestPage, beforeId) => {
      if (limit === 500) {
        return Promise.resolve({ messages: [], has_more: false, next_before_id: 0 });
      }
      if (topic === 'p2p_1_2' && beforeId === 101) {
        return Promise.resolve({
          messages: [{ id: 100, seq_id: 100, topic_id: 'p2p_1_2', from_uid: 2, type: 'text', content: 'older after refresh' }],
          has_more: false,
          next_before_id: 100,
        });
      }
      if (topic === 'p2p_1_3') {
        return Promise.resolve({
        messages: [{ id: 201, topic_id: 'p2p_1_3', from_uid: 3, type: 'text', content: 'topic B' }],
        has_more: false,
        });
      }
      topicALatestRequests += 1;
      return topicALatestRequests === 1 ? initialTopicA.promise : refreshedTopicA.promise;
    });

    await mountTopic(root, 'p2p_1_2');
    const timeline = container.querySelector('.v3-timeline');
    Object.defineProperty(timeline, 'scrollHeight', { configurable: true, value: 1000 });
    Object.defineProperty(timeline, 'clientHeight', { configurable: true, value: 500 });
    timeline.scrollTop = 500;
    await act(async () => {
      initialTopicA.resolve({ messages: latest, has_more: true, next_before_id: 101 });
      await flushPromises();
    });
    await mountTopic(root, 'p2p_1_3');
    await act(async () => {
      await flushPromises();
    });
    await act(async () => {
      renderTopic(root, 'p2p_1_2');
      await Promise.resolve();
    });

    timeline.scrollTop = 0;
    await act(async () => {
      Simulate.scroll(timeline);
      await Promise.resolve();
    });
    expect(api.getMessages.mock.calls.some(
      ([targetTopic, limit, offset, latest, beforeId]) => (
        targetTopic === 'p2p_1_2'
        && limit === 50
        && offset === 50
        && latest === true
        && beforeId === 101
      ),
    )).toBe(false);

    await act(async () => {
      refreshedTopicA.resolve({ messages: latest, has_more: true, next_before_id: 101 });
      await flushPromises();
    });

    expect(api.getMessages).toHaveBeenCalledWith(
      'p2p_1_2',
      50,
      50,
      true,
      101,
      expect.objectContaining({ signal: expect.any(AbortSignal), timeoutMs: 15000 }),
    );
    expect(container.querySelector('[data-message-content="older after refresh"]')).not.toBeNull();
  });

  it('keeps an empty human friend conversation ready for messages', async () => {
    api.getFriends.mockResolvedValue({
      friends: [{
        id: 2,
        username: 'human-friend',
        display_name: 'Human Friend',
        bot: false,
      }],
    });

    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises();
    });

    expect(container.querySelector('.cc-tutorial-empty')).toBeNull();
    expect(container.querySelector('textarea.v3-composer-input').placeholder).toBe('输入消息');
  });

  it('keeps empty agent tasks and human groups free of file tutorials when switching topics', async () => {
    api.getGroupInfo.mockResolvedValueOnce({
      group: { id: 9, name: 'Agent task', kind: 'agent_task', is_agent_task: true },
      members: [
        { user_id: 1, display_name: 'Me', is_bot: false },
        { user_id: 2, display_name: 'Agent Peer', is_bot: true },
      ],
    });

    await mountTopic(root, 'grp_9', { isGroup: true, groupId: 9 });
    await act(async () => {
      await flushPromises();
    });

    expect(container.querySelector('.cc-tutorial-empty')).toBeNull();
    expect(container.querySelector('textarea.v3-composer-input').placeholder).toBe('输入指令，我帮您完成');

    api.getGroupInfo.mockResolvedValueOnce({
      group: { id: 10, name: 'Human group', kind: 'standard' },
      members: [
        { user_id: 1, display_name: 'Me', is_bot: false },
        { user_id: 3, display_name: 'Human Friend', is_bot: false },
      ],
    });

    await mountTopic(root, 'grp_10', { isGroup: true, groupId: 10 });
    await act(async () => {
      await flushPromises();
    });

    expect(container.querySelector('.cc-tutorial-empty')).toBeNull();
    expect(container.querySelector('textarea.v3-composer-input').placeholder).toBe('输入消息');
  });

  it('does not repeat the migrated mobile binding action for bot friends', async () => {
    api.getFriends.mockResolvedValueOnce({
      friends: [
        {
          id: 2,
          username: 'dev-agent',
          display_name: 'Dev Agent',
          bot: true,
        },
      ],
    });

    await mountTopic(root, 'p2p_1_2');

    expect(container.querySelector('button[title="移动端使用"]')).toBeNull();
  });

  it('does not repeat the migrated mobile binding action for roster agents', async () => {
    api.getFriends.mockResolvedValueOnce({
      friends: [
        {
          id: 2,
          username: 'friend-agent',
          display_name: 'Friend Agent',
        },
      ],
    });
    api.getAgents.mockResolvedValueOnce({
      agents: [
        {
          uid: 2,
          username: 'friend-agent',
          display_name: 'Friend Agent',
          relation: 'friend',
          is_bot: true,
        },
      ],
    });

    await mountTopic(root, 'p2p_1_2');

    expect(container.querySelector('button[title="移动端使用"]')).toBeNull();
  });

  it('does not repeat migrated mobile and management actions in a group header', async () => {
    api.getGroupInfo.mockResolvedValueOnce({
      group: { id: 9, name: '前端验收群' },
      members: [{ user_id: 1, display_name: 'Me', is_bot: false }],
    });

    await mountTopic(root, 'grp_9', { isGroup: true, groupId: 9 });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.querySelector('.v3-conversation-actions')).toBeNull();
    expect(container.querySelector('button[title="移动端使用"]')).toBeNull();
    expect(container.querySelector('button[title="群设置"]')).toBeNull();
  });

  it('does not render an Agent selector in an active conversation composer', async () => {
    await mountTopic(root, 'p2p_1_2');

    expect(container.querySelector('.v3-agent-picker')).toBeNull();
    expect(container.querySelector('button[aria-label^="选择 Agent"]')).toBeNull();
  });

  it('reports the owner shared quota to the active conversation header', async () => {
    const onAgentModelChange = vi.fn();
    api.getAgents.mockResolvedValueOnce({
      agents: [{
        uid: 2,
        username: 'friend-agent',
        display_name: 'Friend Agent',
        relation: 'friend',
        is_bot: true,
      }],
    });
    api.getAgentQuota.mockResolvedValueOnce({
      configured: true,
      shared: true,
      summary: {
        source: 'relay',
        model: 'MiniMax-M3',
        reasoning_effort: 'high',
        remaining_percent: 72,
        status: 'normal',
      },
    });

    await mountTopic(root, 'p2p_1_2', { onAgentModelChange });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.getAgentQuota).toHaveBeenCalledWith(2);
    expect(onAgentModelChange).toHaveBeenLastCalledWith({
      isBot: true,
      state: 'ready',
      summary: {
        source: 'relay',
        model: 'MiniMax-M3',
        reasoning_effort: 'high',
        remaining_percent: 72,
        status: 'normal',
      },
    });
    expect(container.querySelector('.v3-agent-quota-pill')).toBeNull();
  });

  it('reports a custom model source to the active conversation header', async () => {
    const onAgentModelChange = vi.fn();
    api.getAgents.mockResolvedValueOnce({
      agents: [{
        uid: 2,
        username: 'friend-agent',
        display_name: 'Friend Agent',
        relation: 'friend',
        is_bot: true,
      }],
    });
    api.getAgentQuota.mockResolvedValueOnce({
      configured: true,
      shared: false,
      summary: {
        source: 'custom',
        model: 'gpt-5.6-terra',
        status: 'custom',
      },
    });

    await mountTopic(root, 'p2p_1_2', { onAgentModelChange });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(onAgentModelChange).toHaveBeenLastCalledWith({
      isBot: true,
      state: 'ready',
      summary: {
        source: 'custom',
        model: 'gpt-5.6-terra',
        status: 'custom',
      },
    });
    expect(container.querySelector('.v3-agent-quota-pill')).toBeNull();
  });

  it('hides the model in a direct human conversation', async () => {
    const onAgentModelChange = vi.fn();
    api.getFriends.mockResolvedValueOnce({
      friends: [{ id: 2, username: 'alice', display_name: 'Alice', account_type: 'human' }],
    });

    await mountTopic(root, 'p2p_1_2', { onAgentModelChange });
    await act(async () => {
      await flushPromises();
    });

    expect(api.getAgentQuota).not.toHaveBeenCalled();
    expect(onAgentModelChange).toHaveBeenLastCalledWith({
      isBot: false,
      state: 'hidden',
      summary: null,
    });
  });

  it('reports the only Agent model and quota for a single-Agent task', async () => {
    const onAgentModelChange = vi.fn();
    api.getGroupInfo.mockResolvedValueOnce({
      group: { id: 9, name: '单 Agent 任务', is_agent_task: true },
      members: [
        { user_id: 1, display_name: 'Me', is_bot: false },
        { user_id: 405, display_name: 'Wanyu', is_bot: true },
      ],
    });
    api.getAgentQuota.mockResolvedValueOnce({
      configured: true,
      shared: true,
      summary: {
        source: 'relay',
        model: 'gpt-5.6-terra',
        reasoning_effort: 'xhigh',
        remaining_percent: 81,
        status: 'normal',
      },
    });

    await mountTopic(root, 'grp_9', {
      isGroup: true,
      groupId: 9,
      onAgentModelChange,
    });
    await act(async () => {
      await flushPromises();
    });

    expect(api.getAgentQuota).toHaveBeenCalledWith(405);
    expect(onAgentModelChange).toHaveBeenLastCalledWith({
      isBot: true,
      state: 'ready',
      summary: {
        source: 'relay',
        model: 'gpt-5.6-terra',
        reasoning_effort: 'xhigh',
        remaining_percent: 81,
        status: 'normal',
      },
    });
  });

  it('reports artifact capability for a single-Agent task', async () => {
    const onActiveAgentChange = vi.fn();
    api.getAgents.mockResolvedValue({
      agents: [{
        uid: 440,
        username: 'doubao',
        display_name: '豆包',
        relation: 'friend',
        is_bot: true,
        cloud_artifacts_enabled: true,
      }],
    });
    api.getGroupInfo.mockResolvedValueOnce({
      group: { id: 9, name: '豆包任务', kind: 'agent_task', is_agent_task: true },
      members: [
        { user_id: 1, display_name: 'Me', is_bot: false },
        { user_id: 440, display_name: '豆包', is_bot: true },
      ],
    });

    await mountTopic(root, 'grp_9', {
      isGroup: true,
      groupId: 9,
      onActiveAgentChange,
    });
    await act(async () => {
      await flushPromises();
    });

    expect(onActiveAgentChange).toHaveBeenLastCalledWith({
      uid: 440,
      relation: 'friend',
      isOwner: false,
      cloud_artifacts_enabled: true,
    });
    expect(api.getCloudArtifacts).toHaveBeenCalledWith(440, 'active', {
      signal: expect.any(AbortSignal),
    });
  });

  it('hides the model for a multi-Agent task', async () => {
    const onAgentModelChange = vi.fn();
    api.getGroupInfo.mockResolvedValueOnce({
      group: { id: 10, name: '多 Agent 任务', is_agent_task: true },
      members: [
        { user_id: 1, display_name: 'Me', is_bot: false },
        { user_id: 405, display_name: 'Wanyu', is_bot: true },
        { user_id: 407, display_name: 'Saturday', is_bot: true },
      ],
    });

    await mountTopic(root, 'grp_10', {
      isGroup: true,
      groupId: 10,
      onAgentModelChange,
    });
    await act(async () => {
      await flushPromises();
    });

    expect(api.getAgentQuota).not.toHaveBeenCalled();
    expect(onAgentModelChange).toHaveBeenLastCalledWith({
      isBot: false,
      state: 'hidden',
      summary: null,
    });
  });

  it('hides the model for a regular group even when one bot is present', async () => {
    const onAgentModelChange = vi.fn();
    api.getGroupInfo.mockResolvedValueOnce({
      group: { id: 11, name: '普通群', kind: 'standard', has_bot: true },
      members: [
        { user_id: 1, display_name: 'Me', is_bot: false },
        { user_id: 405, display_name: 'Wanyu', is_bot: true },
      ],
    });

    await mountTopic(root, 'grp_11', {
      isGroup: true,
      groupId: 11,
      onAgentModelChange,
    });
    await act(async () => {
      await flushPromises();
    });

    expect(api.getAgentQuota).not.toHaveBeenCalled();
    expect(onAgentModelChange).toHaveBeenLastCalledWith({
      isBot: false,
      state: 'hidden',
      summary: null,
    });
  });

  it('reports artifact capability for a regular two-person group with Doubao', async () => {
    const onActiveAgentChange = vi.fn();
    api.getAgents.mockResolvedValue({
      agents: [{
        uid: 440,
        username: 'doubao',
        display_name: '豆包',
        relation: 'friend',
        is_bot: true,
        cloud_artifacts_enabled: true,
      }],
    });
    api.getGroupInfo.mockResolvedValueOnce({
      group: { id: 15, name: '我和豆包', kind: 'standard', has_bot: true },
      members: [
        { user_id: 1, display_name: 'Me', is_bot: false },
        { user_id: 440, display_name: '豆包', is_bot: true },
      ],
    });

    await mountTopic(root, 'grp_15', {
      isGroup: true,
      groupId: 15,
      onActiveAgentChange,
    });
    await act(async () => {
      await flushPromises();
    });

    expect(onActiveAgentChange).toHaveBeenLastCalledWith({
      uid: 440,
      relation: 'friend',
      isOwner: false,
      cloud_artifacts_enabled: true,
    });
  });

  it('ignores a late group-info response after switching to another Artifact-enabled group', async () => {
    const onActiveAgentChange = vi.fn();
    const firstGroup = deferred();
    const secondGroup = deferred();
    api.getAgents.mockResolvedValue({
      agents: [
        {
          uid: 440,
          username: 'doubao',
          display_name: '豆包',
          relation: 'friend',
          is_bot: true,
          cloud_artifacts_enabled: true,
        },
        {
          uid: 310,
          username: 'hakimi',
          display_name: '哈基米',
          relation: 'friend',
          is_bot: true,
          cloud_artifacts_enabled: true,
        },
      ],
    });
    api.getGroupInfo.mockImplementation((requestedGroupID) => (
      requestedGroupID === 21 ? firstGroup.promise : secondGroup.promise
    ));

    await mountTopic(root, 'grp_21', {
      isGroup: true,
      groupId: 21,
      onActiveAgentChange,
    });
    await act(async () => {
      renderTopic(root, 'grp_22', {
        isGroup: true,
        groupId: 22,
        onActiveAgentChange,
      });
      await flushPromises();
    });

    await act(async () => {
      secondGroup.resolve({
        group: { id: 22, name: '我和哈基米', kind: 'agent_task', is_agent_task: true },
        members: [
          { user_id: 1, display_name: 'Me', is_bot: false },
          { user_id: 310, display_name: '哈基米', is_bot: true },
        ],
      });
      await flushPromises();
    });

    expect(api.getCloudArtifacts).toHaveBeenCalledWith(310, 'active', {
      signal: expect.any(AbortSignal),
    });
    expect(onActiveAgentChange).toHaveBeenLastCalledWith(expect.objectContaining({ uid: 310 }));

    await act(async () => {
      firstGroup.resolve({
        group: { id: 21, name: '我和豆包', kind: 'agent_task', is_agent_task: true },
        members: [
          { user_id: 1, display_name: 'Me', is_bot: false },
          { user_id: 440, display_name: '豆包', is_bot: true },
        ],
      });
      await flushPromises();
    });

    expect(api.getCloudArtifacts).not.toHaveBeenCalledWith(440, 'active');
    expect(onActiveAgentChange).toHaveBeenLastCalledWith(expect.objectContaining({ uid: 310 }));
  });

  it('reloads group ownership when groupId changes under the same topic', async () => {
    const onActiveAgentChange = vi.fn();
    const staleGroup = deferred();
    api.getAgents.mockResolvedValue({
      agents: [
        {
          uid: 440,
          username: 'doubao',
          relation: 'friend',
          is_bot: true,
          cloud_artifacts_enabled: true,
        },
        {
          uid: 310,
          username: 'hakimi',
          relation: 'friend',
          is_bot: true,
          cloud_artifacts_enabled: true,
        },
      ],
    });
    api.getGroupInfo.mockImplementation((requestedGroupID) => (
      requestedGroupID === 31
        ? staleGroup.promise
        : Promise.resolve({
          group: { id: 32, name: '已修正群', kind: 'agent_task', is_agent_task: true },
          members: [
            { user_id: 1, is_bot: false },
            { user_id: 310, is_bot: true },
          ],
        })
    ));

    await mountTopic(root, 'grp_pending', {
      isGroup: true,
      groupId: 31,
      onActiveAgentChange,
    });
    await act(async () => {
      renderTopic(root, 'grp_pending', {
        isGroup: true,
        groupId: 32,
        onActiveAgentChange,
      });
      await flushPromises();
    });

    expect(api.getGroupInfo).toHaveBeenCalledWith(32);
    expect(onActiveAgentChange).toHaveBeenLastCalledWith(expect.objectContaining({ uid: 310 }));

    await act(async () => {
      staleGroup.resolve({
        group: { id: 31, name: '过期资料', kind: 'agent_task', is_agent_task: true },
        members: [
          { user_id: 1, is_bot: false },
          { user_id: 440, is_bot: true },
        ],
      });
      await flushPromises();
    });

    expect(onActiveAgentChange).toHaveBeenLastCalledWith(expect.objectContaining({ uid: 310 }));
    expect(api.getCloudArtifacts).not.toHaveBeenCalledWith(440, 'active');
  });

  it('refreshes the active Artifact registry after a delete or restore event', async () => {
    let currentArtifacts = [{
      id: 'lesson-game',
      title: '课堂小游戏',
      url: 'https://artifacts.example.test/by-agent/440/lesson-game/latest/',
    }];
    api.getMessages.mockResolvedValue({
      messages: [{
        id: 701,
        from_uid: 440,
        content: '已发布课堂小游戏',
        created_at: '2026-07-27T00:00:00Z',
      }],
    });
    api.getFriends.mockResolvedValue({ friends: [] });
    api.getAgents.mockResolvedValue({
      agents: [{
        uid: 440,
        topic_id: 'p2p_1_440',
        username: 'doubao',
        display_name: '豆包',
        relation: 'friend',
        is_bot: true,
        account_type: 'bot',
        cloud_artifacts_enabled: true,
      }],
    });
    api.getCloudArtifacts.mockImplementation(() => Promise.resolve({ artifacts: currentArtifacts }));

    await mountTopic(root, 'p2p_1_440');
    await act(async () => {
      await flushPromises();
    });

    expect(container.querySelector('.mock-chat-message')?.dataset.knownArtifactCount).toBe('1');
    const callsBeforeChange = api.getCloudArtifacts.mock.calls.length;
    currentArtifacts = [];

    await act(async () => {
      window.dispatchEvent(new CustomEvent('cc:cloud-artifacts-changed', {
        detail: { agentUid: 440 },
      }));
      await flushPromises();
    });

    expect(api.getCloudArtifacts.mock.calls.length).toBeGreaterThan(callsBeforeChange);
    expect(container.querySelector('.mock-chat-message')?.dataset.knownArtifactCount).toBe('0');
  });

  it('does not announce an Artifact that was already present when history loaded', async () => {
    const artifactURL = 'https://artifacts.example.test/by-agent/440/history/latest/';
    api.getMessages.mockResolvedValue({
      messages: [{
        id: 700,
        from_uid: 440,
        content: `已发布：${artifactURL}`,
        created_at: '2026-07-27T00:00:00Z',
      }],
    });
    api.getFriends.mockResolvedValue({ friends: [] });
    api.getAgents.mockResolvedValue({
      agents: [{
        uid: 440,
        topic_id: 'p2p_1_440',
        username: 'doubao',
        relation: 'friend',
        is_bot: true,
        account_type: 'bot',
        cloud_artifacts_enabled: true,
      }],
    });
    api.getCloudArtifacts.mockResolvedValue({
      artifacts: [{ id: 'history', url: artifactURL }],
    });

    await mountTopic(root, 'p2p_1_440');
    await act(async () => {
      await flushPromises();
    });

    expect(feedbackNotify).not.toHaveBeenCalled();
  });

  it('announces a newly completed republish even when the latest URL is unchanged', async () => {
    const artifactURL = 'https://artifacts.example.test/by-agent/440/reused/latest/';
    api.getMessages.mockResolvedValue({
      messages: [{
        id: 700,
        from_uid: 440,
        content: `已发布：${artifactURL}`,
        created_at: '2026-07-27T00:00:00Z',
      }],
    });
    api.getFriends.mockResolvedValue({ friends: [] });
    api.getAgents.mockResolvedValue({
      agents: [{
        uid: 440,
        topic_id: 'p2p_1_440',
        username: 'doubao',
        relation: 'friend',
        is_bot: true,
        account_type: 'bot',
        cloud_artifacts_enabled: true,
      }],
    });
    api.getCloudArtifacts.mockResolvedValue({
      artifacts: [{ id: 'reused', url: artifactURL, publish_version: 2 }],
    });

    await mountTopic(root, 'p2p_1_440');
    await act(async () => {
      await flushPromises();
    });
    expect(feedbackNotify).not.toHaveBeenCalled();

    await act(async () => {
      wsHandler({
        data: {
          topic: 'p2p_1_440',
          from: 'usr440',
          seq_id: 704,
          type: 'text',
          content: `已重新发布：${artifactURL}`,
        },
      });
      await flushPromises();
    });

    expect(feedbackNotify).toHaveBeenCalledWith({
      tone: 'success',
      message: '已共享内容到云端',
    });
  });

  it('does not announce a share for a gateway application that was already published', async () => {
    // The notice answers "did the thing I just published reach the registry?" A
    // gateway application is already published the moment it is listed, so naming
    // its URL in a new message must not be reported as a fresh share. The notice
    // therefore reads the registry's own artifacts, not the merged card list.
    const gatewayURL = 'https://artifact.catsco.cc/mario-test/';
    api.getMessages.mockResolvedValue({
      messages: [{
        id: 730,
        from_uid: 365,
        content: '准备发布',
        created_at: '2026-10-08T00:00:00Z',
      }],
    });
    api.getFriends.mockResolvedValue({ friends: [] });
    api.getAgents.mockResolvedValue({
      agents: [{
        uid: 365,
        topic_id: 'p2p_1_365',
        username: 'saturday',
        relation: 'friend',
        is_bot: true,
        account_type: 'bot',
        cloud_artifacts_enabled: true,
      }],
    });
    api.getCloudArtifacts.mockResolvedValue({ artifacts: [] });
    api.listArtifactApps.mockResolvedValue({
      apps: [{ id: 'mario-test', title: 'Mini Mario 测试页', url: gatewayURL, status: 'online' }],
    });

    await mountTopic(root, 'p2p_1_365');
    await act(async () => {
      await flushPromises();
    });
    // The gateway application is in the card list...
    expect(container.querySelector('.mock-chat-message')?.dataset.knownArtifactCount).toBe('1');
    expect(feedbackNotify).not.toHaveBeenCalled();

    await act(async () => {
      wsHandler({
        data: {
          topic: 'p2p_1_365',
          from: 'usr365',
          seq_id: 731,
          type: 'text',
          content: `已发布：${gatewayURL}`,
        },
      });
      await flushPromises();
    });

    // Bump the registry revision, which is the other half of the condition: the
    // notice only fires once the registry has been re-read since the message
    // arrived. Without this the test would pass for the wrong reason.
    await act(async () => {
      window.dispatchEvent(new CustomEvent('cc:cloud-artifacts-changed', {
        detail: { agentUid: 365 },
      }));
      await flushPromises();
    });

    // ...but naming it is not a new share, because the registry never gained it.
    expect(feedbackNotify).not.toHaveBeenCalled();
  });

  it('still announces a share when the registry gains the artifact', async () => {
    // The counterpart: the notice must keep working for the case it exists for.
    const artifactURL = 'https://artifacts.example.test/by-agent/365/fresh/latest/';
    api.getMessages.mockResolvedValue({
      messages: [{
        id: 740,
        from_uid: 365,
        content: '准备发布',
        created_at: '2026-10-08T00:00:00Z',
      }],
    });
    api.getFriends.mockResolvedValue({ friends: [] });
    api.getAgents.mockResolvedValue({
      agents: [{
        uid: 365,
        topic_id: 'p2p_1_365',
        username: 'saturday',
        relation: 'friend',
        is_bot: true,
        account_type: 'bot',
        cloud_artifacts_enabled: true,
      }],
    });
    api.getCloudArtifacts.mockResolvedValue({ artifacts: [] });
    api.listArtifactApps.mockResolvedValue({ apps: [] });
    resetArtifactV2ProbeCache();
    api.listArtifactV2Apps.mockRejectedValue(Object.assign(new Error('not found'), { status: 404 }));

    await mountTopic(root, 'p2p_1_365');
    await act(async () => {
      await flushPromises();
    });
    expect(feedbackNotify).not.toHaveBeenCalled();

    await act(async () => {
      wsHandler({
        data: {
          topic: 'p2p_1_365',
          from: 'usr365',
          seq_id: 741,
          type: 'text',
          content: `已发布：${artifactURL}`,
        },
      });
      await flushPromises();
    });

    await act(async () => {
      api.getCloudArtifacts.mockResolvedValue({
        artifacts: [{ id: 'fresh', url: artifactURL }],
      });
      window.dispatchEvent(new CustomEvent('cc:cloud-artifacts-changed', {
        detail: { agentUid: 365 },
      }));
      await flushPromises();
    });

    expect(feedbackNotify).toHaveBeenCalledWith({
      tone: 'success',
      message: '已共享内容到云端',
    });
  });

  it('lets only the latest Artifact registry request update the active Agent state', async () => {
    const firstRegistry = deferred();
    const refreshedRegistry = deferred();
    api.getMessages.mockResolvedValue({
      messages: [{
        id: 702,
        from_uid: 440,
        content: '等待产物列表',
        created_at: '2026-07-27T00:00:00Z',
      }],
    });
    api.getFriends.mockResolvedValue({ friends: [] });
    api.getAgents.mockResolvedValue({
      agents: [{
        uid: 440,
        topic_id: 'p2p_1_440',
        username: 'doubao',
        relation: 'friend',
        is_bot: true,
        account_type: 'bot',
        cloud_artifacts_enabled: true,
      }],
    });
    api.getCloudArtifacts
      .mockImplementationOnce(() => firstRegistry.promise)
      .mockImplementationOnce(() => refreshedRegistry.promise);

    await mountTopic(root, 'p2p_1_440');
    await act(async () => {
      await flushPromises();
    });
    expect(api.getCloudArtifacts).toHaveBeenCalledTimes(1);

    await act(async () => {
      window.dispatchEvent(new CustomEvent('cc:cloud-artifacts-changed', {
        detail: { agentUid: 440 },
      }));
      await flushPromises();
    });
    expect(api.getCloudArtifacts).toHaveBeenCalledTimes(2);

    await act(async () => {
      refreshedRegistry.resolve({
        artifacts: [{
          id: 'latest',
          url: 'https://artifacts.example.test/by-agent/440/latest/latest/',
        }],
      });
      await flushPromises();
    });
    expect(container.querySelector('.mock-chat-message')?.dataset.knownArtifactCount).toBe('1');

    await act(async () => {
      firstRegistry.resolve({ artifacts: [] });
      await flushPromises();
    });
    expect(container.querySelector('.mock-chat-message')?.dataset.knownArtifactCount).toBe('1');
  });

  it('waits for a streamed Artifact URL message to finish before refreshing the registry', async () => {
    api.getMessages.mockResolvedValue({ messages: [] });
    api.getFriends.mockResolvedValue({ friends: [] });
    api.getAgents.mockResolvedValue({
      agents: [{
        uid: 440,
        topic_id: 'p2p_1_440',
        username: 'doubao',
        relation: 'friend',
        is_bot: true,
        account_type: 'bot',
        cloud_artifacts_enabled: true,
      }],
    });

    await mountTopic(root, 'p2p_1_440');
    await act(async () => {
      await flushPromises();
    });
    const callsBeforeStream = api.getCloudArtifacts.mock.calls.length;

    await act(async () => {
      wsHandler({
        data: {
          topic: 'p2p_1_440',
          from: 'usr440',
          type: 'stream_delta',
          content: '已发布：https://artifacts.',
          metadata: { stream_id: 'artifact-stream-1' },
        },
      });
      wsHandler({
        data: {
          topic: 'p2p_1_440',
          from: 'usr440',
          type: 'stream_delta',
          content: 'example.test/by-agent/440/game/latest/',
          metadata: { stream_id: 'artifact-stream-1' },
        },
      });
      await flushPromises();
    });
    expect(api.getCloudArtifacts).toHaveBeenCalledTimes(callsBeforeStream);
    expect(feedbackNotify).not.toHaveBeenCalled();

    api.getCloudArtifacts.mockResolvedValue({
      artifacts: [{
        id: 'game',
        title: '课堂小游戏',
        url: 'https://artifacts.example.test/by-agent/440/game/latest/',
      }],
    });

    await act(async () => {
      wsHandler({
        data: {
          topic: 'p2p_1_440',
          from: 'usr440',
          seq_id: 703,
          type: 'text',
          content: '已发布：https://artifacts.example.test/by-agent/440/game/latest/',
          metadata: { stream_id: 'artifact-stream-1' },
        },
      });
      await flushPromises();
    });
    expect(api.getCloudArtifacts).toHaveBeenCalledTimes(callsBeforeStream + 1);
    expect(feedbackNotify).toHaveBeenCalledWith({
      tone: 'success',
      message: '已共享内容到云端',
    });
  });

  it('recognizes the only task Agent from the Agent roster when member disclosure is absent', async () => {
    const onAgentModelChange = vi.fn();
    api.getAgents.mockResolvedValueOnce({
      agents: [{ uid: 405, display_name: 'Wanyu', is_bot: true }],
    });
    api.getGroupInfo.mockResolvedValueOnce({
      group: { id: 12, name: '旧任务', kind: 'agent_task' },
      members: [
        { user_id: 1, display_name: 'Me', is_bot: false },
        { user_id: 405, display_name: 'Wanyu' },
      ],
    });
    api.getAgentQuota.mockResolvedValueOnce({
      summary: {
        source: 'relay',
        model: 'gpt-5.6-terra',
        remaining_percent: 65,
        status: 'normal',
      },
    });

    await mountTopic(root, 'grp_12', {
      isGroup: true,
      groupId: 12,
      onAgentModelChange,
    });
    await act(async () => {
      await flushPromises();
    });

    expect(api.getAgentQuota).toHaveBeenCalledWith(405);
    expect(onAgentModelChange).toHaveBeenLastCalledWith(expect.objectContaining({
      isBot: true,
      state: 'ready',
      summary: expect.objectContaining({ model: 'gpt-5.6-terra' }),
    }));
  });

  it('keeps a late single-Agent quota response from replacing a multi-Agent hidden state', async () => {
    const onAgentModelChange = vi.fn();
    const slowQuota = deferred();
    api.getGroupInfo.mockImplementation((groupId) => Promise.resolve(groupId === 13 ? {
      group: { id: 13, name: '单 Agent', kind: 'agent_task' },
      members: [
        { user_id: 1, is_bot: false },
        { user_id: 405, is_bot: true },
      ],
    } : {
      group: { id: 14, name: '多 Agent', kind: 'agent_task' },
      members: [
        { user_id: 1, is_bot: false },
        { user_id: 405, is_bot: true },
        { user_id: 407, is_bot: true },
      ],
    }));
    api.getAgentQuota.mockReturnValueOnce(slowQuota.promise);

    await mountTopic(root, 'grp_13', {
      isGroup: true,
      groupId: 13,
      onAgentModelChange,
    });
    await act(async () => {
      await flushPromises();
    });
    expect(api.getAgentQuota).toHaveBeenCalledWith(405);

    await act(async () => {
      renderTopic(root, 'grp_14', {
        isGroup: true,
        groupId: 14,
        onAgentModelChange,
      });
      await flushPromises();
    });
    expect(onAgentModelChange).toHaveBeenLastCalledWith({
      isBot: false,
      state: 'hidden',
      summary: null,
    });

    await act(async () => {
      slowQuota.resolve({
        summary: { source: 'relay', model: 'stale-model', remaining_percent: 99 },
      });
      await flushPromises();
    });
    expect(onAgentModelChange).toHaveBeenLastCalledWith({
      isBot: false,
      state: 'hidden',
      summary: null,
    });
  });

  it('keeps out-of-order quota responses scoped while switching between single-Agent tasks', async () => {
    const onAgentModelChange = vi.fn();
    const firstQuota = deferred();
    const secondQuota = deferred();
    api.getGroupInfo.mockImplementation((groupId) => Promise.resolve({
      group: { id: groupId, name: `任务 ${groupId}`, kind: 'agent_task' },
      members: [
        { user_id: 1, is_bot: false },
        { user_id: groupId === 15 ? 405 : 407, is_bot: true },
      ],
    }));
    api.getAgentQuota.mockImplementation((uid) => (uid === 405 ? firstQuota.promise : secondQuota.promise));

    await mountTopic(root, 'grp_15', {
      isGroup: true,
      groupId: 15,
      onAgentModelChange,
    });
    await act(async () => {
      await flushPromises();
    });
    await act(async () => {
      renderTopic(root, 'grp_16', {
        isGroup: true,
        groupId: 16,
        onAgentModelChange,
      });
      await flushPromises();
    });

    await act(async () => {
      secondQuota.resolve({
        summary: { source: 'relay', model: 'MiniMax-M3', remaining_percent: 74 },
      });
      await flushPromises();
    });
    expect(onAgentModelChange).toHaveBeenLastCalledWith(expect.objectContaining({
      state: 'ready',
      summary: expect.objectContaining({ model: 'MiniMax-M3' }),
    }));

    await act(async () => {
      firstQuota.resolve({
        summary: { source: 'relay', model: 'stale-model', remaining_percent: 95 },
      });
      await flushPromises();
    });
    expect(onAgentModelChange).toHaveBeenLastCalledWith(expect.objectContaining({
      state: 'ready',
      summary: expect.objectContaining({ model: 'MiniMax-M3' }),
    }));
  });

  it('clears peer typing immediately when a peer final reply arrives', async () => {
    await mountTopic(root, 'p2p_1_2');

    await act(async () => {
      wsHandler({
        info: {
          topic: 'p2p_1_2',
          what: 'kp',
          from: 'usr2',
        },
      });
    });

    expect(container.textContent).toContain('输入');
    const typingStatus = container.querySelector('.v3-peer-typing');
    expect(typingStatus?.getAttribute('role')).toBe('status');
    expect(typingStatus?.querySelector('.v3-peer-typing-label')).not.toBeNull();
    expect(typingStatus?.querySelector('.v3-avatar-col')).toBeNull();

    await act(async () => {
      wsHandler({
        data: {
          seq_id: 22,
          seq: 22,
          topic: 'p2p_1_2',
          from: 'usr2',
          content: 'done',
          type: 'text',
          msg_type: 'text',
        },
      });
    });

    expect(container.textContent).not.toContain('输入');
    expect(container.querySelector('.v3-peer-typing')).toBeNull();
  });

  it('keeps the current reading position when streaming and scrolling overlap an older-history load', async () => {
    const initialHistory = deferred();
    const olderHistory = deferred();
    api.getMessages
      .mockImplementationOnce(() => initialHistory.promise)
      .mockImplementationOnce(() => olderHistory.promise);

    await mountTopic(root, 'p2p_1_2');
    const timeline = container.querySelector('.v3-timeline');
    let scrollHeight = 1000;
    let scrollTop = 0;
    Object.defineProperty(timeline, 'scrollHeight', {
      configurable: true,
      get: () => (
        container.querySelector('[data-message-content="older message"]') ? 1100 : scrollHeight
      ),
    });
    Object.defineProperty(timeline, 'clientHeight', { configurable: true, value: 500 });
    Object.defineProperty(timeline, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value) => {
        scrollTop = value;
      },
    });
    timeline.getBoundingClientRect = vi.fn(() => ({ top: 0, bottom: 500 }));
    const messageRectSpy = vi.spyOn(window.HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function getBoundingClientRect() {
        if (this.dataset?.searchMessageId === '101') {
          if (container.querySelector('[data-message-content="older message"]')) {
            return { top: 180, bottom: 220 };
          }
          if (container.querySelector('.oc-history-load') && scrollTop >= 200) {
            return { top: -40, bottom: 0 };
          }
          if (container.querySelector('.oc-history-load')) {
            return { top: 120, bottom: 160 };
          }
          return { top: 100, bottom: 140 };
        }
        if (this.dataset?.searchMessageId === '102') {
          if (container.querySelector('[data-message-content="older message"]')) {
            return { top: 300, bottom: 340 };
          }
          if (container.querySelector('.oc-history-load') && scrollTop >= 200) {
            return { top: 140, bottom: 180 };
          }
          if (container.querySelector('.oc-history-load')) {
            return { top: 320, bottom: 360 };
          }
          return { top: 300, bottom: 340 };
        }
        return { top: 0, bottom: 0 };
      });

    await act(async () => {
      initialHistory.resolve({
        messages: [
          {
            id: 101,
            seq_id: 101,
            topic_id: 'p2p_1_2',
            from_uid: 2,
            type: 'text',
            content: 'earlier visible message',
          },
          {
            id: 102,
            seq_id: 102,
            topic_id: 'p2p_1_2',
            from_uid: 2,
            type: 'text',
            content: 'latest message',
          },
        ],
        has_more: true,
        next_before_id: 101,
      });
      await flushPromises();
    });
    expect(scrollTop).toBe(1000);

    scrollTop = 100;
    await act(async () => {
      Simulate.scroll(timeline);
      await Promise.resolve();
    });

    scrollHeight = 1020;
    await act(async () => {
      wsHandler({
        data: {
          topic: 'p2p_1_2',
          from: 'usr2',
          type: 'stream_delta',
          content: 'stream update',
          metadata: { stream_id: 'stream-before-history' },
        },
      });
      await flushPromises();
    });
    // The loading row shifts the original anchor down by 20px.
    // Compensate as soon as it appears, before the fetch resolves.
    expect(scrollTop).toBe(120);

    scrollTop = 220;
    await act(async () => {
      Simulate.scroll(timeline);
      await Promise.resolve();
    });

    await act(async () => {
      olderHistory.resolve({
        messages: [{
          id: 100,
          seq_id: 100,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          type: 'text',
          content: 'older message',
        }],
        has_more: false,
        next_before_id: 100,
      });
      await flushPromises();
    });
    messageRectSpy.mockRestore();
    expect(scrollTop).toBe(380);
  });

  it('keeps following when the reader returns to the live edge during an older-history load', async () => {
    const initialHistory = deferred();
    const olderHistory = deferred();
    api.getMessages
      .mockImplementationOnce(() => initialHistory.promise)
      .mockImplementationOnce(() => olderHistory.promise);

    await mountTopic(root, 'p2p_1_2');
    const timeline = container.querySelector('.v3-timeline');
    let scrollHeight = 1000;
    let scrollTop = 0;
    Object.defineProperty(timeline, 'scrollHeight', {
      configurable: true,
      get: () => scrollHeight,
    });
    Object.defineProperty(timeline, 'clientHeight', { configurable: true, value: 500 });
    Object.defineProperty(timeline, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value) => {
        scrollTop = value;
      },
    });

    await act(async () => {
      initialHistory.resolve({
        messages: [{
          id: 101,
          seq_id: 101,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          type: 'text',
          content: 'latest message',
        }],
        has_more: true,
        next_before_id: 101,
      });
      await flushPromises();
    });

    scrollTop = 100;
    await act(async () => {
      Simulate.scroll(timeline);
      await Promise.resolve();
    });

    scrollTop = 500;
    await act(async () => {
      Simulate.scroll(timeline);
      await Promise.resolve();
    });

    scrollHeight = 1100;
    await act(async () => {
      olderHistory.resolve({
        messages: [{
          id: 100,
          seq_id: 100,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          type: 'text',
          content: 'older message',
        }],
        has_more: false,
        next_before_id: 100,
      });
      await flushPromises();
    });

    expect(scrollTop).toBe(1100);
  });

  it('keeps auto-follow enabled when an inner timeline scroller receives up-scroll gestures', async () => {
    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises();
    });
    const timeline = container.querySelector('.v3-timeline');
    let scrollHeight = 1000;
    let scrollTop = 500;
    Object.defineProperty(timeline, 'scrollHeight', {
      configurable: true,
      get: () => scrollHeight,
    });
    Object.defineProperty(timeline, 'clientHeight', { configurable: true, value: 500 });
    Object.defineProperty(timeline, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value) => {
        scrollTop = value;
      },
    });

    await act(async () => {
      Simulate.scroll(timeline);
      await Promise.resolve();
    });

    const nestedScroller = document.createElement('div');
    nestedScroller.className = 'v3-working-steps';
    timeline.append(nestedScroller);
    await act(async () => {
      nestedScroller.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -56 }));
      const touchStart = new Event('touchstart', { bubbles: true });
      Object.defineProperty(touchStart, 'touches', { value: [{ clientY: 320 }] });
      nestedScroller.dispatchEvent(touchStart);
      const touchMove = new Event('touchmove', { bubbles: true });
      Object.defineProperty(touchMove, 'touches', { value: [{ clientY: 376 }] });
      nestedScroller.dispatchEvent(touchMove);
      await Promise.resolve();
    });

    scrollHeight = 1100;
    await act(async () => {
      wsHandler({
        data: {
          seq_id: 36,
          seq: 36,
          topic: 'p2p_1_2',
          from: 'usr2',
          content: 'fresh message',
          type: 'text',
          msg_type: 'text',
        },
      });
      await flushPromises();
    });

    expect(scrollTop).toBe(1100);
  });

  it('follows runtime-only updates while the reader remains at the bottom', async () => {
    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises();
    });
    const timeline = container.querySelector('.v3-timeline');
    let scrollHeight = 1000;
    let scrollTop = 500;
    Object.defineProperty(timeline, 'scrollHeight', {
      configurable: true,
      get: () => scrollHeight,
    });
    Object.defineProperty(timeline, 'clientHeight', { configurable: true, value: 500 });
    Object.defineProperty(timeline, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value) => {
        scrollTop = value;
      },
    });

    await act(async () => {
      Simulate.scroll(timeline);
      await Promise.resolve();
    });

    scrollHeight = 1080;
    await act(async () => {
      wsHandler({
        data: {
          seq_id: 37,
          seq: 37,
          topic: 'p2p_1_2',
          from: 'usr2',
          content: {
            revision: 1,
            updatedAt: Date.now(),
            steps: [{ text: 'still working', status: 'in_progress' }],
          },
          type: 'runtime_plan',
          msg_type: 'runtime_plan',
        },
      });
      await flushPromises();
    });
    expect(scrollTop).toBe(1080);

    scrollHeight = 1110;
    await act(async () => {
      wsHandler({
        info: {
          topic: 'p2p_1_2',
          what: 'kp',
          from: 'usr2',
        },
      });
      await flushPromises();
    });
    expect(scrollTop).toBe(1110);
  });

  it('keeps auto-follow after an upward wheel gesture cannot move a short timeline', async () => {
    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises();
    });
    const timeline = container.querySelector('.v3-timeline');
    let scrollHeight = 500;
    let scrollTop = 0;
    Object.defineProperty(timeline, 'scrollHeight', {
      configurable: true,
      get: () => scrollHeight,
    });
    Object.defineProperty(timeline, 'clientHeight', { configurable: true, value: 500 });
    Object.defineProperty(timeline, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value) => {
        scrollTop = value;
      },
    });

    await act(async () => {
      Simulate.scroll(timeline);
      Simulate.wheel(timeline, { deltaY: -56 });
      await Promise.resolve();
    });

    scrollHeight = 1000;
    await act(async () => {
      wsHandler({
        data: {
          seq_id: 38,
          seq: 38,
          topic: 'p2p_1_2',
          from: 'usr2',
          content: {
            revision: 1,
            updatedAt: Date.now(),
            steps: [{ text: 'short timeline update', status: 'in_progress' }],
          },
          type: 'runtime_plan',
          msg_type: 'runtime_plan',
        },
      });
      await flushPromises();
    });

    expect(scrollTop).toBe(1000);
  });

  it('keeps auto-follow after an upward touch gesture cannot move a short timeline', async () => {
    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises();
    });
    const timeline = container.querySelector('.v3-timeline');
    let scrollHeight = 500;
    let scrollTop = 0;
    Object.defineProperty(timeline, 'scrollHeight', {
      configurable: true,
      get: () => scrollHeight,
    });
    Object.defineProperty(timeline, 'clientHeight', { configurable: true, value: 500 });
    Object.defineProperty(timeline, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value) => {
        scrollTop = value;
      },
    });

    await act(async () => {
      Simulate.scroll(timeline);
      Simulate.touchStart(timeline, { touches: [{ clientY: 320 }] });
      Simulate.touchMove(timeline, { touches: [{ clientY: 376 }] });
      await Promise.resolve();
    });

    scrollHeight = 1000;
    await act(async () => {
      wsHandler({
        data: {
          seq_id: 39,
          seq: 39,
          topic: 'p2p_1_2',
          from: 'usr2',
          content: {
            revision: 1,
            updatedAt: Date.now(),
            steps: [{ text: 'short timeline update', status: 'in_progress' }],
          },
          type: 'runtime_plan',
          msg_type: 'runtime_plan',
        },
      });
      await flushPromises();
    });

    expect(scrollTop).toBe(1000);
  });

  it('keeps a manually up-scrolled conversation fixed during a runtime-plan update', async () => {
    await mountTopic(root, 'p2p_1_2');
    const timeline = container.querySelector('.v3-timeline');
    Object.defineProperty(timeline, 'scrollHeight', { configurable: true, value: 1000 });
    Object.defineProperty(timeline, 'clientHeight', { configurable: true, value: 500 });

    timeline.scrollTop = 500;
    await act(async () => {
      Simulate.scroll(timeline);
      await Promise.resolve();
    });

    timeline.scrollTop = 444;
    await act(async () => {
      Simulate.wheel(timeline, { deltaY: -56 });
      Simulate.scroll(timeline);
      await Promise.resolve();
    });

    const scrollCallsBeforeUpdate = window.HTMLElement.prototype.scrollIntoView.mock.calls.length;
    await act(async () => {
      wsHandler({
        data: {
          seq_id: 28,
          seq: 28,
          topic: 'p2p_1_2',
          from: 'usr2',
          content: {
            revision: 1,
            updatedAt: Date.now(),
            steps: [{ text: '仍在加载', status: 'in_progress' }],
          },
          type: 'runtime_plan',
          msg_type: 'runtime_plan',
        },
      });
      await Promise.resolve();
    });

    expect(timeline.scrollTop).toBe(444);
    expect(window.HTMLElement.prototype.scrollIntoView)
      .toHaveBeenCalledTimes(scrollCallsBeforeUpdate);
  });

  it('does not resume auto-follow after browser anchoring adjusts a near-bottom reader', async () => {
    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises();
    });
    const timeline = container.querySelector('.v3-timeline');
    let scrollHeight = 1000;
    let scrollTop = 500;
    Object.defineProperty(timeline, 'scrollHeight', {
      configurable: true,
      get: () => scrollHeight,
    });
    Object.defineProperty(timeline, 'clientHeight', { configurable: true, value: 500 });
    Object.defineProperty(timeline, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value) => {
        scrollTop = value;
      },
    });

    await act(async () => {
      Simulate.scroll(timeline);
      await Promise.resolve();
    });

    scrollTop = 444;
    await act(async () => {
      Simulate.wheel(timeline, { deltaY: -56 });
      Simulate.scroll(timeline);
      await Promise.resolve();
    });

    // Native scroll anchoring can compensate for new content above the reader
    // without representing an explicit request to return to the live edge.
    scrollHeight = 1100;
    scrollTop = 544;
    await act(async () => {
      Simulate.scroll(timeline);
      await Promise.resolve();
    });

    scrollHeight = 1180;
    await act(async () => {
      wsHandler({
        data: {
          seq_id: 29,
          seq: 29,
          topic: 'p2p_1_2',
          from: 'usr2',
          content: {
            revision: 1,
            updatedAt: Date.now(),
            steps: [{ text: '仍在加载', status: 'in_progress' }],
          },
          type: 'runtime_plan',
          msg_type: 'runtime_plan',
        },
      });
      await flushPromises();
    });

    expect(scrollTop).toBe(544);
  });

  it('stops auto-follow when a touch drag moves toward older messages', async () => {
    await mountTopic(root, 'p2p_1_2');
    const timeline = container.querySelector('.v3-timeline');
    Object.defineProperty(timeline, 'scrollHeight', { configurable: true, value: 1000 });
    Object.defineProperty(timeline, 'clientHeight', { configurable: true, value: 500 });

    timeline.scrollTop = 500;
    await act(async () => {
      Simulate.scroll(timeline);
      Simulate.touchStart(timeline, { touches: [{ clientY: 320 }] });
      timeline.scrollTop = 444;
      Simulate.scroll(timeline);
      Simulate.touchMove(timeline, { touches: [{ clientY: 376 }] });
      await Promise.resolve();
    });

    const scrollCallsBeforeUpdate = window.HTMLElement.prototype.scrollIntoView.mock.calls.length;
    await act(async () => {
      wsHandler({
        data: {
          seq_id: 30,
          seq: 30,
          topic: 'p2p_1_2',
          from: 'usr2',
          content: '正在处理',
          type: 'tool_use',
          msg_type: 'tool_use',
          metadata: { id: 'tool-30', input: { task: '加载进度' } },
        },
      });
      await Promise.resolve();
    });

    expect(timeline.scrollTop).toBe(444);
    expect(window.HTMLElement.prototype.scrollIntoView)
      .toHaveBeenCalledTimes(scrollCallsBeforeUpdate);
  });

  it('follows fresh messages within the timeline without scrolling the page', async () => {
    const initialHistory = deferred();
    api.getMessages.mockImplementationOnce(() => initialHistory.promise);

    await mountTopic(root, 'p2p_1_2');
    const timeline = container.querySelector('.v3-timeline');
    let scrollTop = 0;
    Object.defineProperty(timeline, 'scrollHeight', { configurable: true, value: 1000 });
    Object.defineProperty(timeline, 'clientHeight', { configurable: true, value: 500 });
    Object.defineProperty(timeline, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value) => {
        scrollTop = value;
      },
    });

    await act(async () => {
      initialHistory.resolve({
        messages: [{
          id: 29,
          seq_id: 29,
          topic_id: 'p2p_1_2',
          from_uid: 2,
          type: 'text',
          content: '最新回复',
        }],
        has_more: false,
      });
      await flushPromises();
    });

    expect(scrollTop).toBe(1000);
    expect(window.HTMLElement.prototype.scrollIntoView).not.toHaveBeenCalled();
  });

  it('hides the transient runtime plan once the same plan is persisted in working messages', async () => {
    await mountTopic(root, 'p2p_1_2');

    const steps = [
      { text: '梳理 Boss 逻辑', status: 'in_progress' },
      { text: '试玩并打包', status: 'pending' },
    ];
    await act(async () => {
      wsHandler({
        data: {
          seq_id: 24,
          seq: 24,
          topic: 'p2p_1_2',
          from: 'usr2',
          content: { revision: 1, updatedAt: Date.now(), steps },
          type: 'runtime_plan',
          msg_type: 'runtime_plan',
        },
      });
    });
    expect(container.querySelector('.v3-runtime-plan-card')).not.toBeNull();

    await act(async () => {
      wsHandler({
        data: {
          seq_id: 25,
          seq: 25,
          topic: 'p2p_1_2',
          from: 'usr2',
          content: 'update_plan',
          type: 'tool_use',
          msg_type: 'tool_use',
          metadata: {
            id: 'plan-25',
            input: {
              steps: steps.map((step) => ({
                step: step.text,
                status: step.status,
              })),
            },
          },
        },
      });
    });

    expect(container.querySelector('.v3-runtime-plan-card')).toBeNull();
    expect(container.querySelector('[data-working-only="true"]')).not.toBeNull();
  });

  it('keeps the runtime plan visible when persisted steps have older statuses', async () => {
    await mountTopic(root, 'p2p_1_2');

    const runtimeSteps = [
      { text: '梳理 Boss 逻辑', status: 'in_progress' },
      { text: '试玩并打包', status: 'pending' },
    ];
    await act(async () => {
      wsHandler({
        data: {
          seq_id: 26,
          seq: 26,
          topic: 'p2p_1_2',
          from: 'usr2',
          content: { revision: 2, updatedAt: Date.now(), steps: runtimeSteps },
          type: 'runtime_plan',
          msg_type: 'runtime_plan',
        },
      });
      wsHandler({
        data: {
          seq_id: 27,
          seq: 27,
          topic: 'p2p_1_2',
          from: 'usr2',
          content: 'update_plan',
          type: 'tool_use',
          msg_type: 'tool_use',
          metadata: {
            id: 'plan-27',
            input: {
              steps: runtimeSteps.map((step) => ({
                step: step.text,
                status: 'pending',
              })),
            },
          },
        },
      });
    });

    expect(container.querySelector('.v3-runtime-plan-card')).not.toBeNull();
    expect(container.querySelector('[data-working-only="true"]')).not.toBeNull();
  });

  it('expands a runtime plan without crashing the conversation view', async () => {
    await mountTopic(root, 'p2p_1_2');

    await act(async () => {
      wsHandler({
        data: {
          seq_id: 23,
          seq: 23,
          topic: 'p2p_1_2',
          from: 'usr2',
          content: {
            revision: 1,
            updatedAt: Date.now(),
            steps: [
              { text: '定位白屏原因', status: 'completed' },
              { text: '验证计划展开', status: 'in_progress' },
            ],
          },
          type: 'runtime_plan',
          msg_type: 'runtime_plan',
        },
      });
    });

    const toggle = container.querySelector('.v3-runtime-plan-toggle');
    expect(toggle).not.toBeNull();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-controls')).toMatch(/^runtime-plan-steps-/);
    expect(container.querySelector('.v3-runtime-plan-steps')).toBeNull();

    await act(async () => {
      Simulate.click(toggle);
    });

    const stepsRegion = container.querySelector('.v3-runtime-plan-steps');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(stepsRegion?.id).toBe(toggle.getAttribute('aria-controls'));
    expect(stepsRegion?.getAttribute('role')).toBe('region');
    expect(stepsRegion?.textContent).toContain('验证计划展开');
  });

  it('keeps the composer border active from sending until the Agent final reply', async () => {
    api.getAgents.mockResolvedValueOnce({
      agents: [{
        uid: 2,
        id: 2,
        topic_id: 'p2p_1_2',
        display_name: 'Agent Two',
        is_bot: true,
        relation: 'friend',
      }],
    });
    await mountTopic(root, 'p2p_1_2');
    await act(async () => {
      await flushPromises();
    });

    const textarea = container.querySelector('textarea.v3-composer-input');
    await act(async () => {
      typeDraft(textarea, '开始处理这个任务');
    });
    await act(async () => {
      Simulate.keyDown(textarea, { key: 'Enter', shiftKey: false });
      await flushPromises();
    });

    const composerBox = container.querySelector('.v3-composer-box');
    expect(composerBox.classList.contains('is-agent-reply-active')).toBe(true);
    expect(composerBox.getAttribute('aria-busy')).toBe('true');

    await act(async () => {
      wsHandler({
        data: {
          seq_id: 101,
          seq: 101,
          topic: 'p2p_1_2',
          from: 'usr2',
          content: '任务已经完成',
          type: 'text',
          msg_type: 'text',
        },
      });
    });

    expect(composerBox.classList.contains('is-agent-reply-active')).toBe(false);
    expect(composerBox.getAttribute('aria-busy')).toBe('false');
  });

  describe('gateway applications reach the card list', () => {
    // The unit tests cover merging and mapping in isolation. This one goes through
    // the registry effect itself, so it fails if the gateway list is dropped,
    // mis-wired, or fetched from the wrong place — the way this feature would
    // actually regress.
    const gatewayApp = {
      id: 'mario-test',
      title: 'Mini Mario 测试页',
      agent: '440',
      url: 'https://artifact.catsco.cc/mario-test/',
      status: 'online',
    };

    it.each([
      ['owner window', 'agentWindow', 'resolved'],
      ['publisher catalog despite a registry error', 'agentCatalog', 'rejected'],
      ['publisher catalog before other catalogs answer', 'agentCatalog', 'pending'],
    ])('includes a gateway application from the %s', async (_label, scope, registry) => {
      api.getMessages.mockResolvedValue({
        messages: [{
          id: 720,
          from_uid: 440,
          content: `已发布应用 ${gatewayApp.url}`,
          created_at: '2026-10-08T00:00:00Z',
        }],
      });
      api.getFriends.mockResolvedValue({ friends: [] });
      api.getAgents.mockResolvedValue({
        agents: [{
          uid: 440,
          topic_id: 'p2p_1_440',
          username: 'doubao',
          display_name: '豆包',
          relation: 'friend',
          is_bot: true,
          account_type: 'bot',
          cloud_artifacts_enabled: true,
        }],
      });
      let releaseRegistry;
      if (registry === 'pending') {
        api.getCloudArtifacts.mockImplementation(() => new Promise((resolve) => { releaseRegistry = resolve; }));
      } else if (registry === 'rejected') {
        api.getCloudArtifacts.mockRejectedValue(new Error('registry unavailable'));
      } else {
        api.getCloudArtifacts.mockResolvedValue({ artifacts: [] });
      }
      api.listArtifactApps.mockImplementation((_agent, options) => {
        if (options[scope]) return Promise.resolve({ apps: [gatewayApp] });
        if (registry === 'pending') return new Promise(() => {});
        return Promise.resolve({ apps: [] });
      });

      await mountTopic(root, 'p2p_1_440');
      await act(async () => {
        await flushPromises();
      });

      expect(container.querySelector('.mock-chat-message')?.dataset.knownArtifactCount).toBe('1');
      expect(api.listArtifactApps).toHaveBeenCalledWith(440, expect.objectContaining({ [scope]: true }));
      if (releaseRegistry) {
        await act(async () => {
          releaseRegistry({ artifacts: [{ id: 'other', url: 'https://example.test/other/' }] });
          await flushPromises();
        });
        expect(container.querySelector('.mock-chat-message')?.dataset.knownArtifactCount).toBe('2');
      }
    });

    it('opens the application in the sidebar when its card is clicked', async () => {
      // The card and the sidebar's application list must be one path, not two:
      // the sidebar's viewer is what carries the conversation and the visitor's
      // identity, and it is what "open in a new page" needs.
      api.getMessages.mockResolvedValue({
        messages: [{
          id: 722,
          from_uid: 440,
          content: `已发布：${gatewayApp.url}`,
          created_at: '2026-10-08T00:00:00Z',
        }],
      });
      api.getFriends.mockResolvedValue({ friends: [] });
      api.getAgents.mockResolvedValue({
        agents: [{
          uid: 440,
          topic_id: 'p2p_1_440',
          username: 'doubao',
          display_name: '豆包',
          relation: 'friend',
          is_bot: true,
          account_type: 'bot',
          cloud_artifacts_enabled: true,
        }],
      });
      api.getCloudArtifacts.mockResolvedValue({ artifacts: [] });
      api.listArtifactApps.mockResolvedValue({ apps: [gatewayApp] });

      await mountTopic(root, 'p2p_1_440');
      await act(async () => {
        await flushPromises();
      });

      const openButton = container.querySelector('.mock-open-artifact-app');
      expect(openButton).not.toBeNull();
      await act(async () => {
        Simulate.click(openButton);
        await flushPromises();
      });

      const panel = container.querySelector('.cloud-artifacts-panel');
      expect(panel).not.toBeNull();
      expect(panel.querySelector('.cloud-artifacts-gateway-viewer-title')?.textContent).toBe('Mini Mario 测试页');
      expect(panel.querySelector('[role="tablist"]')).toBeNull();
      expect(api.requestArtifactLaunch).toHaveBeenCalledWith({ app: 'mario-test', topic_id: 'p2p_1_440' });

      await act(async () => { panel.querySelector('[aria-label="返回应用列表"]').click(); });
      expect(panel.querySelector('iframe')).toBeNull();
      expect(JSON.parse(localStorage.getItem(artifactPanelStorageKey(1))).topics.p2p_1_440)
        .toMatchObject({ open: true, tab: 'gateway', app: null });

      await act(async () => { container.querySelector('.mock-open-artifact-app').click(); });
      expect(panel.querySelector('iframe')).not.toBeNull();
    });

    it('keeps the application alive across a conversation switch and back', async () => {
      // The panel must survive leaving the conversation and returning to it:
      // an unmounted iframe loses the application's own state (a half-filled
      // form, a scroll position, a running task) and starts over from scratch.
      api.getMessages.mockResolvedValue({
        messages: [{
          id: 722,
          from_uid: 440,
          content: `已发布：${gatewayApp.url}`,
          created_at: '2026-10-08T00:00:00Z',
        }],
      });
      api.getFriends.mockResolvedValue({ friends: [] });
      api.getAgents.mockResolvedValue({
        agents: [{
          uid: 440,
          topic_id: 'p2p_1_440',
          username: 'doubao',
          display_name: '豆包',
          relation: 'friend',
          is_bot: true,
          account_type: 'bot',
          cloud_artifacts_enabled: true,
        }],
      });
      api.getCloudArtifacts.mockResolvedValue({ artifacts: [] });
      api.listArtifactApps.mockResolvedValue({ apps: [gatewayApp] });

      await mountTopic(root, 'p2p_1_440');
      await act(async () => {
        await flushPromises();
      });
      await act(async () => {
        Simulate.click(container.querySelector('.mock-open-artifact-app'));
        await flushPromises();
      });

      const frame = activeGatewayFrame(container);
      expect(frame).not.toBeNull();
      const srcBefore = frame.getAttribute('src');
      api.requestArtifactLaunch.mockClear();

      // Leaving keeps the frame alive, hidden. That is what preserves a running
      // application: nothing is torn down and nothing has to be launched again.
      await mountTopic(root, 'p2p_1_3');
      await act(async () => {
        await flushPromises();
      });
      expect(activeGatewayFrame(container)).toBe(frame);
      expect(frame.closest('.v3-file-preview-shell').hasAttribute('inert')).toBe(true);

      // Coming back shows the very same frame, so whatever it was running is
      // still running.
      await mountTopic(root, 'p2p_1_440');
      await act(async () => {
        await flushPromises();
      });
      const frameAfter = activeGatewayFrame(container);
      expect(frameAfter).toBe(frame);
      expect(frameAfter.closest('.v3-file-preview-shell').hasAttribute('inert')).toBe(false);
      expect(frameAfter.getAttribute('src')).toBe(srcBefore);
      expect(api.requestArtifactLaunch).not.toHaveBeenCalled();
    });

    it('keeps four conversations each on their own application', async () => {
      // The report that started this: open a different application in four
      // conversations, switch around, and one of them shows a neighbour's
      // application. Each record is the only source of truth here.
      const apps = [1, 2, 3, 4].map((n) => ({
        id: `app-${n}`,
        title: `应用${n}`,
        url: `https://artifact.catsco.cc/app-${n}/`,
        agent_uid: 7,
      }));
      const topics = ['p2p_1_71', 'p2p_1_72', 'p2p_1_73', 'p2p_1_74'];

      api.getFriends.mockResolvedValue({ friends: [] });
      api.getMessages.mockResolvedValue({ messages: [] });
      api.getCloudArtifacts.mockResolvedValue({ artifacts: [] });
      api.listArtifactApps.mockResolvedValue({ apps });
      api.getAgents.mockResolvedValue({
        agents: [{ uid: 7, topic_id: topics[0], username: 'rachel', display_name: 'Rachel',
          relation: 'friend', is_bot: true, account_type: 'bot', cloud_artifacts_enabled: true }],
      });
      // A distinct launch code per request, so a duplicate load would show up.
      let minted = 0;
      api.requestArtifactLaunch.mockImplementation(async () => {
        minted += 1;
        return { launch_url: `https://artifact.catsco.cc/_launch/${minted}` };
      });

      // Open a different application in each conversation.
      for (let index = 0; index < topics.length; index += 1) {
        await mountTopic(root, topics[index], {
          cloudArtifactsRequest: {
            requestId: `req-${index}`,
            agentUid: 7,
            topicId: topics[index],
            initialTab: 'gateway',
            app: apps[index],
          },
        });
        await act(async () => {
          await flushPromises();
        });
        // The frame must keep the launch address: that address is what carries
        // the visitor's identity. Navigating to the plain application address
        // after load was tried and reverted — the app reloaded without its code
        // and every open landed on "需要先确认身份". The title names the app,
        // which is what proves this conversation is not showing a neighbour's.
        const launchFrame = activeGatewayFrame(container);
        expect(launchFrame?.getAttribute('title')).toBe(apps[index].title);
        expect(launchFrame?.getAttribute('src')).toMatch(/\/_launch\/\d+$/);
        await act(async () => {
          Simulate.load(launchFrame);
          await Promise.resolve();
        });
        // A load must not rewrite the address away from the launch code.
        expect(activeGatewayFrame(container)?.getAttribute('src'))
          .toMatch(/\/_launch\/\d+$/);
      }

      // Come back to each one in a different order: every conversation must
      // still show its own application, never a neighbour's.
      for (const index of [2, 0, 3, 1]) {
        await mountTopic(root, topics[index]);
        await act(async () => {
          await flushPromises();
        });
        // The frame title names the application. Asserting it here is what
        // catches "this conversation shows a neighbour's app". The address stays
        // on the launch code: that is what carries identity, and a load must not
        // rewrite it away.
        const frameBack = activeGatewayFrame(container);
        expect(frameBack?.getAttribute('title')).toBe(apps[index].title);
        await act(async () => {
          Simulate.load(frameBack);
          await Promise.resolve();
        });
        expect(activeGatewayFrame(container)?.getAttribute('src'))
          .toMatch(/\/_launch\/\d+$/);
      }
      // Whether a switch reuses the live frame is covered by "keeps the
      // application alive across a conversation switch and back". This test is
      // about ownership only: no conversation may render another one's app.
    });

    it('opens the application in a new page at its own address', async () => {
      // A new tab must not carry the hosted viewer URL: that address names this
      // conversation and the owning bot, which is wrong to show in an address bar
      // and wrong to hand to anyone else. The tab asks for a launch first, so the
      // application still learns who opened it, and falls back to its own address.
      api.getMessages.mockResolvedValue({
        messages: [{
          id: 723,
          from_uid: 440,
          content: `已发布：${gatewayApp.url}`,
          created_at: '2026-10-08T00:00:00Z',
        }],
      });
      api.getFriends.mockResolvedValue({ friends: [] });
      api.getAgents.mockResolvedValue({
        agents: [{
          uid: 440,
          topic_id: 'p2p_1_440',
          username: 'doubao',
          display_name: '豆包',
          relation: 'friend',
          is_bot: true,
          account_type: 'bot',
          cloud_artifacts_enabled: true,
        }],
      });
      api.getCloudArtifacts.mockResolvedValue({ artifacts: [] });
      api.listArtifactApps.mockResolvedValue({ apps: [gatewayApp] });
      const opened = [];
      const openSpy = vi.spyOn(window, 'open').mockImplementation((url) => {
        opened.push(String(url));
        return null;
      });

      try {
        await mountTopic(root, 'p2p_1_440');
        await act(async () => {
          await flushPromises();
        });

        const newPageButton = container.querySelector('.mock-open-artifact-app-new-page');
        expect(newPageButton).not.toBeNull();
        await act(async () => {
          Simulate.click(newPageButton);
          await flushPromises();
        });
        // Leaving the conversation behind is confirmed first.
        expect(opened).toHaveLength(0);
        // The confirmation is portalled onto the document, outside this view.
        const confirmButton = [...document.querySelectorAll('button')]
          .find((button) => button.textContent === '仍然打开');
        expect(confirmButton).not.toBeNull();
        expect(document.body.textContent).toContain('新页面打开，则不再绑定会话');
        await act(async () => {
          Simulate.click(confirmButton);
          await flushPromises();
        });
      } finally {
        openSpy.mockRestore();
      }

      expect(opened).toHaveLength(1);
      // The tab opens the application's own address, which is the address to show
      // and to share. Identity comes from the platform's domain cookie, so no
      // launch code is spent and the conversation never appears in the URL.
      expect(opened[0]).toBe('https://artifact.catsco.cc/mario-test/');
      expect(opened[0]).not.toContain('artifact-viewer');
      expect(opened[0]).not.toContain('_launch');
      // The sidebar must not be opened as a side effect of the handoff.
      expect(container.querySelector('.cloud-artifacts-panel')).toBeNull();
    });

    it('still lists registry artifacts when the gateway list is unavailable', async () => {
      // A gateway outage must cost the gateway's cards, not the registry's.
      api.getMessages.mockResolvedValue({
        messages: [{
          id: 721,
          from_uid: 440,
          content: '已发布课堂小游戏',
          created_at: '2026-10-08T00:00:00Z',
        }],
      });
      api.getFriends.mockResolvedValue({ friends: [] });
      api.getAgents.mockResolvedValue({
        agents: [{
          uid: 440,
          topic_id: 'p2p_1_440',
          username: 'doubao',
          display_name: '豆包',
          relation: 'friend',
          is_bot: true,
          account_type: 'bot',
          cloud_artifacts_enabled: true,
        }],
      });
      api.getCloudArtifacts.mockResolvedValue({
        artifacts: [{
          id: 'lesson-game',
          title: '课堂小游戏',
          url: 'https://artifacts.example.test/by-agent/440/lesson-game/latest/',
        }],
      });
      api.listArtifactApps.mockRejectedValue(new Error('artifact_gateway_unavailable'));

      await mountTopic(root, 'p2p_1_440');
      await act(async () => {
        await flushPromises();
      });

      expect(container.querySelector('.mock-chat-message')?.dataset.knownArtifactCount).toBe('1');
    });

    it('renders registry cards without waiting for the gateway list', async () => {
      // The gateway list only adds cards; it must not gate the registry's own. An
      // earlier version awaited both with Promise.all, so every registry card
      // waited on the gateway — up to the gateway's bound — even though the
      // registry had already answered.
      const registryURL = 'https://artifacts.example.test/by-agent/365/lesson/latest/';
      api.getMessages.mockResolvedValue({
        messages: [{ id: 750, from_uid: 365, content: '准备发布', created_at: '2026-10-08T00:00:00Z' }],
      });
      api.getFriends.mockResolvedValue({ friends: [] });
      api.getAgents.mockResolvedValue({
        agents: [{
          uid: 365,
          topic_id: 'p2p_1_365',
          username: 'saturday',
          relation: 'friend',
          is_bot: true,
          account_type: 'bot',
          cloud_artifacts_enabled: true,
        }],
      });
      api.getCloudArtifacts.mockResolvedValue({
        artifacts: [{ id: 'lesson', url: registryURL }],
      });
      let releaseGateway;
      api.listArtifactApps.mockImplementation(() => new Promise((resolve) => { releaseGateway = resolve; }));

      await mountTopic(root, 'p2p_1_365');
      await act(async () => {
        await flushPromises();
      });

      // The gateway has not answered yet, and the registry card is already here.
      expect(container.querySelector('.mock-chat-message')?.dataset.knownArtifactCount).toBe('1');

      await act(async () => {
        releaseGateway({ apps: [{ id: 'gw', title: 'GW', url: 'https://artifact.catsco.cc/gw/' }] });
        await flushPromises();
      });

      // And the gateway's own card joins once it arrives.
      expect(container.querySelector('.mock-chat-message')?.dataset.knownArtifactCount).toBe('2');
    });
  });

});

describe('gateway applications in the artifact registry', () => {
  it('maps a gateway application into the shape the cards read', () => {
    // Cards match a URL in the message text against this list. A gateway
    // application only produces a card if it is in here, so the mapping has to
    // keep the URL and give the card a kind to branch its subtitle on.
    expect(gatewayAppsAsArtifacts([{
      id: 'xiantu-ai',
      title: '仙途 · AI修仙模拟器',
      url: 'https://artifact.catsco.cc/xiantu-ai/',
      status: 'online',
    }])).toEqual([{
      id: 'xiantu-ai',
      title: '仙途 · AI修仙模拟器',
      kind: 'mini_app',
      url: 'https://artifact.catsco.cc/xiantu-ai/',
      updated_at: null,
    }]);
  });

  it('falls back to the id when an application has no title', () => {
    const [mapped] = gatewayAppsAsArtifacts([{ id: 'unnamed', url: 'https://artifact.catsco.cc/unnamed/' }]);
    expect(mapped.title).toBe('unnamed');
  });

  it('carries the owning bot and every published address onto the card', () => {
    // The viewer addresses an application by agent, and a launch follows the
    // domain the caller signed in to. Dropping either leaves the card unable to
    // open the application outside the generic file preview.
    const [mapped] = gatewayAppsAsArtifacts([{
      id: 'xiantu-ai',
      title: '仙途 · AI修仙模拟器',
      agent: '365',
      url: 'https://artifact.catsco.cc/xiantu-ai/',
      urls: ['https://artifact.catsco.cc/xiantu-ai/', 'https://artifact.catsco.cn/xiantu-ai/'],
    }]);
    expect(mapped.agent_uid).toBe(365);
    expect(mapped.urls).toEqual([
      'https://artifact.catsco.cc/xiantu-ai/',
      'https://artifact.catsco.cn/xiantu-ai/',
    ]);
  });

  it('addresses a merged application by the conversation agent, not the first publisher', () => {
    // Ownership is per user, so the owner-scoped catalogue can return an
    // application first published by another of the user's bots. The open
    // binding follows the conversation's agent (§9.4); carrying the first
    // publisher made the sidebar reject its own fresh binding as a mismatch and
    // fall back to a guest view.
    const [mapped] = gatewayAppsAsArtifacts([{
      id: 'xiantu-ai',
      agent: '365',
      url: 'https://artifact.catsco.cc/xiantu-ai/',
    }], 440);
    expect(mapped.agent_uid).toBe(440);
  });

  it('omits an owner or address list that the gateway did not supply', () => {
    // Absent is not the same as zero: inventing an owner would send the viewer to
    // an application under an account that does not own it.
    const [mapped] = gatewayAppsAsArtifacts([{ id: 'no-owner', url: 'https://artifact.catsco.cc/no-owner/' }]);
    expect(mapped).not.toHaveProperty('agent_uid');
    expect(mapped).not.toHaveProperty('urls');
  });

  it('ignores an owner that is not a usable agent id', () => {
    const [mapped] = gatewayAppsAsArtifacts([{ id: 'bad-owner', agent: 'not-a-number', url: 'https://artifact.catsco.cc/bad-owner/' }]);
    expect(mapped).not.toHaveProperty('agent_uid');
  });

  it('carries the visibility the card needs to describe its share link', () => {
    // The card's share action copies this address. Only the gateway knows whether
    // a recipient can open it, so `private` has to travel with the card.
    const [secret] = gatewayAppsAsArtifacts([{ id: 'secret', url: 'https://artifact.catsco.cc/secret/', visibility: 'private' }]);
    expect(secret.visibility).toBe('private');
    const [open] = gatewayAppsAsArtifacts([{ id: 'open', url: 'https://artifact.catsco.cc/open/', visibility: 'public' }]);
    expect(open.visibility).toBe('public');
    // An older gateway sends no field at all, which must not read as either one.
    const [legacy] = gatewayAppsAsArtifacts([{ id: 'legacy', url: 'https://artifact.catsco.cc/legacy/' }]);
    expect(legacy).not.toHaveProperty('visibility');
  });

  it('drops entries without a usable id or url instead of rendering a broken card', () => {
    expect(gatewayAppsAsArtifacts([
      { id: '', url: 'https://artifact.catsco.cc/a/' },
      { id: 'b', url: '' },
      { url: 'https://artifact.catsco.cc/c/' },
      null,
    ])).toEqual([]);
  });

  it('tolerates a missing or non-array list', () => {
    expect(gatewayAppsAsArtifacts(undefined)).toEqual([]);
    expect(gatewayAppsAsArtifacts(null)).toEqual([]);
    expect(gatewayAppsAsArtifacts({ apps: [] })).toEqual([]);
  });

  it('keeps both sources, because a registry artifact and a gateway app can differ', () => {
    const merged = mergeArtifactSources(
      [{ id: 'stored', url: 'https://artifacts.example.test/by-agent/440/stored/latest/' }],
      gatewayAppsAsArtifacts([{ id: 'live', url: 'https://artifact.catsco.cc/live/' }]),
    );
    expect(merged.map((artifact) => artifact.id)).toEqual(['stored', 'live']);
  });

  it('keeps both addresses when one application is published to both systems', () => {
    // A card is matched by URL, and each entry carries one URL. The registry and
    // the gateway address the same application differently — promo-content-studio
    // is the real case — so collapsing them onto one entry would silently remove
    // the other address's card.
    const merged = mergeArtifactSources(
      [{ id: 'same', kind: 'html', publish_version: 2, url: 'https://agent-1.artifacts.example.test/artifacts/same/latest/' }],
      gatewayAppsAsArtifacts([{ id: 'same', title: 'Same', url: 'https://artifact.catsco.cc/same/' }]),
    );
    expect(merged.map((artifact) => artifact.url)).toEqual([
      'https://agent-1.artifacts.example.test/artifacts/same/latest/',
      'https://artifact.catsco.cc/same/',
    ]);
    expect(merged[0].publish_version).toBe(2);
    expect(merged[1].kind).toBe('mini_app');
  });

  it('does not double an entry that both sources spell the same way', () => {
    const merged = mergeArtifactSources(
      [{ id: 'same', url: 'https://artifact.catsco.cc/same/' }],
      [{ id: 'same', kind: 'mini_app', url: 'https://artifact.catsco.cc/same/' }],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0].kind).toBeUndefined();
  });

  it('lends the gateway visibility to a registry entry that owns the same address', () => {
    // The registry half describes the same address and wins the dedupe, but it
    // carries no visibility: only the gateway enforces it. Without this the card
    // would fall back to "the recipient needs no account" for a private app.
    const registry = [{ id: 'secret', url: 'https://artifact.catsco.cc/secret/' }];
    const merged = mergeArtifactSources(
      registry,
      gatewayAppsAsArtifacts([{ id: 'secret', url: 'https://artifact.catsco.cc/secret/', visibility: 'private' }]),
    );
    expect(merged).toHaveLength(1);
    expect(merged[0].visibility).toBe('private');
    // Copy on write: the registry entry itself is not rewritten.
    expect(registry[0].visibility).toBeUndefined();
  });

  it('keeps two entries when the same address is written with and without a trailing slash', () => {
    // The dedupe key normalizes the query and hash away but keeps the trailing
    // slash, and the card matcher normalizes the same way, so the two forms are
    // two distinct addresses as far as matching is concerned. Keeping both is
    // therefore correct rather than a duplicate: each one matches its own URL in
    // a message. Every gateway URL currently ends in a slash, so this does not
    // arise in practice today — the test pins the behaviour so a future change to
    // the normalization has to decide this on purpose.
    const merged = mergeArtifactSources(
      [{ id: 'same', url: 'https://artifact.catsco.cc/same' }],
      [{ id: 'same', kind: 'mini_app', url: 'https://artifact.catsco.cc/same/' }],
    );
    expect(merged.map((artifact) => artifact.url)).toEqual([
      'https://artifact.catsco.cc/same',
      'https://artifact.catsco.cc/same/',
    ]);
  });

  it('ignores the query string and fragment when deciding identity', () => {
    const merged = mergeArtifactSources(
      [{ id: 'same', url: 'https://artifact.catsco.cc/same/' }],
      [{ id: 'same', kind: 'mini_app', url: 'https://artifact.catsco.cc/same/?v=2#top' }],
    );
    expect(merged).toHaveLength(1);
  });

  it('handles both sources being empty', () => {
    expect(mergeArtifactSources([], [])).toEqual([]);
    expect(mergeArtifactSources(undefined, undefined)).toEqual([]);
  });
});

describe('MessagesView gateway annotation flow', () => {
  // Protocol-valid JPEG header bytes: SOI + SOF0 carrying the declared
  // geometry + EOI, so the real shared host accepts the fixture.
  function fakeJPEG(width, height) {
    const raw = new Uint8Array([0xFF, 0xD8, 0xFF, 0xC0, 0x00, 0x11, 0x08,
      height >> 8, height & 0xFF, width >> 8, width & 0xFF, 0x03,
      0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xFF, 0xD9]);
    let binary = '';
    raw.forEach((byte) => { binary += String.fromCharCode(byte); });
    return `data:image/jpeg;base64,${btoa(binary)}`;
  }
  const jpeg = fakeJPEG(800, 600);
  // The host derives crop geometry from the target rect plus 16 CSSpx
  // padding, so fixtures must use the exact expected crop size.
  const CROP = { width: 114, height: 108 };
  const screenshotPair = (rect = { x: 0.2, y: 0.3, width: 0.1, height: 0.08 },
    viewport = { width: 800, height: 600 }) => {
    const left = Math.max(0, Math.floor(rect.x * 800 - 16));
    const top = Math.max(0, Math.floor(rect.y * 600 - 16));
    const right = Math.min(800, Math.ceil((rect.x + rect.width) * 800 + 16));
    const bottom = Math.min(600, Math.ceil((rect.y + rect.height) * 600 + 16));
    return { screenshots: [
      { role: 'full', mime_type: 'image/jpeg', data_url: fakeJPEG(800, 600), width: 800, height: 600 },
      { role: 'crop', mime_type: 'image/jpeg', data_url: fakeJPEG(right - left, bottom - top),
        width: right - left, height: bottom - top },
    ] };
  };
  let container;
  let root;
  let wsHandler;
  const APP_ORIGIN = 'https://artifact.catsco.cc';

  beforeEach(() => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.clear();
    sessionStorage.clear();
    artifactPreviewChannels.length = 0;
    vi.stubGlobal('BroadcastChannel', MockArtifactPreviewChannel);
    api.getMessages.mockResolvedValue({ messages: [] });
    api.getFriends.mockResolvedValue({ friends: [] });
    api.getAgents.mockResolvedValue({ agents: [] });
    api.getAgentQuota.mockResolvedValue({ configured: false, shared: true });
    api.createChannelIdentityMobileLink.mockResolvedValue({ qr_value: 'https://app.catsco.cc/mobile-link' });
    api.getGroupInfo.mockResolvedValue({ members: [], group: null });
    api.createArtifactContextSnapshot.mockResolvedValue({
      contract_version: 'catsco.artifact-context-ref.v1',
      context_ref: `acr_${'x'.repeat(43)}`,
      expires_at: '2026-08-14T12:05:00Z',
      revision: 1,
    });
    api.invalidateArtifactContextSnapshot.mockResolvedValue({ ok: true });
    api.sendArtifactAnnotations.mockResolvedValue({ seq_id: 100, metadata: {} });
    api.getCloudWorkers.mockResolvedValue({ workers: [] });
    api.getCloudArtifacts.mockResolvedValue({ artifacts: [], viewer_relation: 'owner' });
    api.listArtifactApps.mockResolvedValue({
      apps: [{
        id: 'saturday-demo',
        title: 'Saturday 演示应用',
        url: `${APP_ORIGIN}/saturday-demo/`,
        status: 'ready',
        updated_at: '2026-09-17T08:36:11.972Z',
      }],
    });
    api.revokeArtifactOpenBinding.mockResolvedValue({});

    api.requestArtifactLaunch.mockImplementation(async ({ topic_id }) => ({
      launch_url: `${APP_ORIGIN}/saturday-demo/`,
      open_binding: { contract_version: 'catsco.artifact-open-binding.v1',
        open_ref: `aob_${topic_id === 'p2p_1_3' ? 'B' : 'A'}`.padEnd(40, 'x'),
        topic_id, agent_uid: 7, app_id: 'saturday-demo', app_origin: APP_ORIGIN,
        expires_at: '2099-01-01T00:00:00Z' },
    }));
    api.getAgentFiles.mockResolvedValue({ files: [], has_more: false, next_before_id: 0 });
    api.getTopicFiles.mockResolvedValue({ files: [], has_more: false, next_before_id: 0 });
    api.uploadFile.mockResolvedValue({
      file_key: '20260610_default.jpg',
      url: '/uploads/images/20260610_default.jpg',
      name: 'default.jpg',
      size: 12,
      mime_type: 'image/jpeg',
    });
    api.getMobileUploadSession.mockResolvedValue({ session_id: 'abc123', files: [] });
    screenshotRequest.mockReset().mockResolvedValue(screenshotPair());
    useRealScreenshotHost.current = false;
    api.uploadFile.mockImplementation(async file => ({ file_key: file.name,
      url: `/uploads/images/${file.name}`, name: file.name, size: file.size, mime_type: 'image/jpeg' }));
    isMobileConversationShareBrowser.mockReturnValue(false);
    wsHandler = null;
    onWSMessage.mockImplementation((handler) => {
      wsHandler = handler;
      return vi.fn();
    });
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    vi.useRealTimers();
    vi.unstubAllGlobals();
    container.remove();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  async function openGatewayAppInSidebar(topic = 'p2p_1_2') {
    await mountTopic(root, topic, {
      cloudArtifactsRequest: {
        requestId: 'req-annotations',
        agentUid: 7,
        topicId: topic,
        initialTab: 'gateway',
      },
    });
    expect(container.querySelector('.cloud-artifacts-list')).not.toBeNull();
    await act(async () => {
      container.querySelector('.cloud-artifact-main').click();
      await Promise.resolve();
    });
    const frame = activeGatewayFrame(container);
    expect(frame).not.toBeNull();
    return frame;
  }

  function sdkMessage(frame, data) {
    window.dispatchEvent(new MessageEvent('message', {
      data,
      origin: APP_ORIGIN,
      source: frame.contentWindow,
    }));
  }

  // Faithful SDK replay against the real host bridge. The connect handshake
  // posted by the host on frame load is captured (session_id + request_id);
  // ready echoes both, and the target arrives in the same session with the
  // capture page attached (matching B's four-gate target validation).
  const lastConnect = new WeakMap();
  async function followupReady(frame, page = { path: '/board' }, reconnected = false) {
    if (!reconnected) {
      const contentWindow = frame.contentWindow;
      const original = contentWindow.postMessage.bind(contentWindow);
      contentWindow.postMessage = (data, targetOrigin) => {
        if (data?.type === 'catsco.gateway.annotation.connect.v1') lastConnect.set(frame, data);
        return original(data, targetOrigin);
      };
      await act(async () => {
        Simulate.load(frame);
        await Promise.resolve();
      });
    }
    const connect = lastConnect.get(frame);
    expect(connect).toBeTruthy();
    await act(async () => {
      sdkMessage(frame, {
        type: 'catsco.gateway.annotation.ready.v1',
        contract_version: 'catsco.gateway-annotation-bridge.v1',
        session_id: connect.session_id,
        request_id: connect.request_id,
        capabilities: ['element', 'text', 'region'],
        screenshot_supported: true,
        page,
      });
      await Promise.resolve();
    });
    return connect;
  }

  async function followupCapture(frame, connect, page, id = 'a1', comment = '',
    rect = { x: .2, y: .3, width: .1, height: .08 }) {
    const toggle = frame.closest('.cloud-artifacts-panel').querySelector('[aria-label="批注应用"]');
    if (toggle.getAttribute('aria-pressed') !== 'true') await act(async () => toggle.click());
    await act(async () => {
      sdkMessage(frame, {
        type: 'catsco.gateway.annotation.target.v1',
        contract_version: 'catsco.gateway-annotation-bridge.v1',
        session_id: connect.session_id,
        page,
        selection: {
          id,
          kind: 'element',
          label: '',
          target: { element_id: `submit-${id}`, selector: `button#submit-${id}`,
            rect, coordinate_space: 'viewport',
            viewport: { width: 800, height: 600, scroll_x: 0, scroll_y: 0 } },
        },
      });
      await Promise.resolve();
    });
    const editor = document.querySelector('.gateway-annotation-popover textarea');
    expect(editor).not.toBeNull();
    if (comment) await submitInline(comment);
    return editor;
  }

  async function submitInline(comment) {
    const editor = document.querySelector('.gateway-annotation-popover textarea');
    expect(editor).not.toBeNull();
    await act(async () => typeDraft(editor, comment));
    await act(async () => {
      document.querySelector('.gateway-annotation-popover-actions button:last-child').click();
      await flushPromises();
    });
  }

  const draftCards = () => [...container.querySelectorAll('.v3-composer-context .v3-file-annotation-card')];
  const composerInput = () => container.querySelector('.v3-composer textarea');

  async function sendAnnotationDrafts(count = 1) {
    const sendButton = container.querySelector(`.v3-send[aria-label="发送 ${count} 条批注"]`);
    expect(sendButton?.disabled).toBe(false);
    await act(async () => {
      sendButton.click();
      await flushPromises();
    });
  }


  test('re-posts the annotation handshake until the frame answers', async () => {
    // Only the timer APIs are faked: mounting relies on promises and on Date.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const frame = await openGatewayAppInSidebar();

    const contentWindow = frame.contentWindow;
    const posted = [];
    const original = contentWindow.postMessage.bind(contentWindow);
    contentWindow.postMessage = (data, targetOrigin) => {
      posted.push(data);
      return original(data, targetOrigin);
    };
    const connects = () => posted.filter((m) => m?.type === 'catsco.gateway.annotation.connect.v1');

    await act(async () => {
      Simulate.load(frame);
      await Promise.resolve();
    });
    expect(connects()).toHaveLength(1);
    const first = connects()[0];

    // A frame document installs its listener asynchronously; a connect that
    // arrives too early is dropped silently. The host must re-post the SAME
    // handshake instead of giving up after one attempt.
    await act(async () => { vi.advanceTimersByTime(400); });
    expect(connects()).toHaveLength(2);
    expect(connects()[1].session_id).toBe(first.session_id);
    expect(connects()[1].request_id).toBe(first.request_id);

    await act(async () => { vi.advanceTimersByTime(800); });
    expect(connects()).toHaveLength(3);
    expect(connects()[2].session_id).toBe(first.session_id);

    // Once the frame answers, the retry schedule stops: no further posts even
    // after the whole schedule has elapsed.
    await act(async () => {
      sdkMessage(frame, {
        type: 'catsco.gateway.annotation.ready.v1',
        contract_version: 'catsco.gateway-annotation-bridge.v1',
        session_id: first.session_id,
        request_id: first.request_id,
        capabilities: ['element', 'text', 'region'],
        screenshot_supported: true,
        page: { path: '/board' },
      });
      await flushPromises();
    });
    const answered = connects().length;
    await act(async () => { vi.advanceTimersByTime(10_000); await flushPromises(); });
    expect(connects()).toHaveLength(answered);
    expect(container.querySelector('[aria-label="批注应用"]').getAttribute('aria-pressed')).toBe('false');
  });

  test('a runtime that answers the first connect is never later declared dead', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const frame = await openGatewayAppInSidebar();

    // A fast runtime answers inside the very post that carries the handshake,
    // so ready lands while retransmit()/connect() is still on the stack. That
    // is the case where a self-re-arming retry chain outlives the handshake it
    // was waiting for and, at the last step, reports a failure for a channel
    // the user is already using.
    const contentWindow = frame.contentWindow;
    const posted = [];
    const original = contentWindow.postMessage.bind(contentWindow);
    contentWindow.postMessage = (data, targetOrigin) => {
      posted.push(data);
      if (data?.type === 'catsco.gateway.annotation.connect.v1') {
        window.dispatchEvent(new MessageEvent('message', {
          data: {
            type: 'catsco.gateway.annotation.ready.v1',
            contract_version: 'catsco.gateway-annotation-bridge.v1',
            session_id: data.session_id,
            request_id: data.request_id,
            capabilities: ['element', 'text', 'region'],
            screenshot_supported: true,
            page: { path: '/board' },
          },
          origin: APP_ORIGIN,
          source: contentWindow,
        }));
      }
      return original(data, targetOrigin);
    };
    const connects = () => posted.filter((m) => m?.type === 'catsco.gateway.annotation.connect.v1');
    const notice = () => container.querySelector('.cloud-artifacts-annotation-note [role="status"]')?.textContent || '';

    await act(async () => {
      Simulate.load(frame);
      await Promise.resolve();
    });
    expect(connects()).toHaveLength(1);

    // Let the entire retry schedule elapse. Nothing should change: the
    // handshake succeeded on the first attempt, so no notice may appear and no
    // extra handshake may be posted.
    await act(async () => { vi.advanceTimersByTime(30_000); await flushPromises(); });
    expect(notice()).not.toContain('暂时无法批注');
    expect(connects()).toHaveLength(1);
    expect(container.querySelector('[aria-label="批注应用"]')).not.toBeNull();
  });

  test('reports an unresponsive runtime only after the last retry', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const frame = await openGatewayAppInSidebar();

    const contentWindow = frame.contentWindow;
    const posted = [];
    const original = contentWindow.postMessage.bind(contentWindow);
    contentWindow.postMessage = (data, targetOrigin) => {
      posted.push(data);
      return original(data, targetOrigin);
    };
    const connects = () => posted.filter((m) => m?.type === 'catsco.gateway.annotation.connect.v1');
    const notice = () => container.querySelector('.cloud-artifacts-annotation-note [role="status"]')?.textContent || '';

    await act(async () => {
      Simulate.load(frame);
      await Promise.resolve();
    });
    expect(connects()).toHaveLength(1);

    // No runtime answer at all: the earlier steps must stay silent, otherwise a
    // slow frame would show a failure notice it would then have to retract.
    await act(async () => { vi.advanceTimersByTime(2_499); await flushPromises(); });
    expect(connects().length).toBeGreaterThan(1);
    expect(notice()).not.toContain('暂时无法批注');

    // Only after the last step is the runtime declared unresponsive.
    await act(async () => { vi.advanceTimersByTime(1_501); await flushPromises(); });
    expect(notice()).toContain('这个网页暂时无法批注，可刷新应用后再试。');
    await act(async () => container.querySelector('[aria-label="关闭批注提示"]').click());
    expect(notice()).toBe('');
    const annotation = container.querySelector('[aria-label="批注应用"]');
    await act(async () => annotation.click());
    expect(annotation.getAttribute('aria-pressed')).toBe('false');
    expect(notice()).toContain('这个网页暂时无法批注，可刷新应用后再试。');
  });

  test('new-task handoff waits for a bound SDK handshake before selecting and sends to the new topic', async () => {
    const topic = 'grp_901';
    await mountTopic(root, topic, {
      isGroup: true, groupId: 901,
      cloudArtifactsRequest: {
        requestId: 'new-task-annotation', topicId: topic, agentUid: 7, initialTab: 'gateway',
        startAnnotation: true,
        app: { id: 'saturday-demo', title: 'Saturday', url: `${APP_ORIGIN}/saturday-demo/` },
      },
    });
    const frame = activeGatewayFrame(container);
    expect(frame).not.toBeNull();
    expect(api.requestArtifactLaunch).toHaveBeenCalledWith({ app: 'saturday-demo', topic_id: topic });
    expect(container.querySelector('[aria-label="批注应用"]').getAttribute('aria-pressed')).toBe('false');
    const page = { path: '/board', revision: 'r1' };
    const connect = await followupReady(frame, page);
    expect(container.querySelector('[aria-label="批注应用"]').getAttribute('aria-pressed')).toBe('true');
    expect(api.sendArtifactAnnotations).not.toHaveBeenCalled();
    await act(async () => {
      sdkMessage(frame, {
        type: 'catsco.gateway.annotation.target.v1', contract_version: 'catsco.gateway-annotation-bridge.v1',
        session_id: connect.session_id, page,
        selection: { id: 'first', kind: 'element', target: { element_id: 'submit-btn', selector: '#submit-btn',
          rect: { x: .2, y: .3, width: .1, height: .08 }, coordinate_space: 'viewport',
          viewport: { width: 800, height: 600, scroll_x: 0, scroll_y: 0 } } },
      });
      await flushPromises();
    });
    await submitInline('first annotation');
    expect(api.sendArtifactAnnotations).not.toHaveBeenCalled();
    await sendAnnotationDrafts();
    expect(api.sendArtifactAnnotations).toHaveBeenCalledTimes(1);
    const payload = api.sendArtifactAnnotations.mock.calls[0][0];
    expect(payload.open_ref).toBe(`aob_A`.padEnd(40, 'x'));
    expect(payload.gateway_annotations).toMatchObject({ app_id: 'saturday-demo', agent_uid: 7 });
    expect(payload.content_blocks.filter(block => block.type === 'image')).toHaveLength(2);
  });

  test('adds an inline annotation to the composer and allows sending without a supplement', async () => {
    const frame = await openGatewayAppInSidebar();
    const page = { path: '/board', revision: 'r1' };
    const connect = await followupReady(frame, page);
    const button = container.querySelector('[aria-label="批注应用"]');
    expect(container.querySelector('.cloud-artifacts-overflow summary[aria-label="更多操作"]')).not.toBeNull();
    expect(container.querySelector('[data-annotation-mode]')).toBeNull();
    expect(container.querySelector('.cloud-artifacts-gateway-annotation-tools')).toBeNull();
    await followupCapture(frame, connect, page);
    expect(document.querySelector('.gateway-annotation-popover')).not.toBeNull();
    expect(container.querySelector('.v3-gateway-annotation-editor')).toBeNull();
    expect(container.querySelector('.v3-gateway-annotation-bar')).toBeNull();
    expect(container.querySelector('.v3-composer textarea').value).toBe('');
    expect(document.querySelector('.gateway-annotation-popover-actions button:last-child').textContent).toBe('添加批注');
    await submitInline('改成蓝色');
    expect(document.querySelector('.gateway-annotation-popover')).toBeNull();
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(draftCards()).toHaveLength(1);
    expect(draftCards()[0].textContent).toContain('改成蓝色');
    expect(draftCards()[0].querySelector('img').src).toBe(fakeJPEG(112, 80));
    expect(composerInput().placeholder).toBe('本批批注的补充说明（可选）');
    expect(api.uploadFile).not.toHaveBeenCalled();
    expect(api.sendArtifactAnnotations).not.toHaveBeenCalled();
    expect(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1')).toBeNull();
    await sendAnnotationDrafts();
    expect(api.sendArtifactAnnotations).toHaveBeenCalledTimes(1);
    expect(api.sendMessage).not.toHaveBeenCalled();
    const payload = api.sendArtifactAnnotations.mock.calls[0][0];
    expect(payload.open_ref).toBe('aob_A'.padEnd(40, 'x'));
    expect(payload.content).toBe('改成蓝色');
    expect(payload.gateway_annotations.page).toEqual(page);
    expect(payload.gateway_annotations.annotations).toMatchObject([{ id: 'a1', kind: 'element', body: '改成蓝色' }]);
    expect(draftCards()).toHaveLength(0);
    expect(feedbackNotify).toHaveBeenCalledWith(expect.objectContaining({ tone: 'success' }));
    expect(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1')).toBeNull();
  });

  test('keeps typing through a busy second capture and sends both notes and one shared instruction once', async () => {
    useRealScreenshotHost.current = true;
    const frame = await openGatewayAppInSidebar();
    const page = { path: '/board', revision: 'r1' };
    const connect = await followupReady(frame, page);
    const shots = [];
    vi.spyOn(frame.contentWindow, 'postMessage').mockImplementation(data => {
      if (data?.type === 'catsco.gateway.annotation.screenshot.request.v1') shots.push(data);
    });
    const reply = fields => act(async () => {
      sdkMessage(frame, { ...shots.at(-1), type: 'catsco.gateway.annotation.screenshot.result.v1', warnings: [], ...fields });
    });
    await followupCapture(frame, connect, page, 'first');
    await reply(screenshotPair());
    await submitInline('这里是什么？');
    expect(draftCards()).toHaveLength(1);

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const input = await followupCapture(frame, connect, page, 'second');
    await reply({ error: { code: 'capture-busy' } });
    await act(async () => typeDraft(input, '调整这个位置'));
    expect(document.querySelector('.gateway-annotation-popover [role="alert"]')).toBeNull();
    const add = document.querySelector('.gateway-annotation-popover-actions button:last-child');
    expect(add.disabled).toBe(false);
    await act(async () => add.click());
    expect(add.textContent).toBe('添加中…');
    expect(add.disabled).toBe(true);
    expect(frame.style.pointerEvents).toBe('none');
    expect(draftCards()).toHaveLength(1);
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(shots.map(item => item.selection_id)).toEqual(['first', 'second', 'second']);
    await reply({ ...screenshotPair(), warnings: ['sensitive-content-masked'] });
    vi.useRealTimers();
    expect(frame.style.pointerEvents).toBe('');
    expect(document.querySelector('.gateway-annotation-popover')).toBeNull();
    expect(draftCards()).toHaveLength(2);
    expect(api.sendArtifactAnnotations).not.toHaveBeenCalled();
    await act(async () => typeDraft(composerInput(), '一起改好'));
    await sendAnnotationDrafts(2);
    expect(api.sendArtifactAnnotations).toHaveBeenCalledTimes(1);
    const [sent] = api.sendArtifactAnnotations.mock.calls[0];
    expect(sent.content).toBe('一起改好');
    expect(sent.gateway_annotations.annotations.map(note => note.body)).toEqual(['这里是什么？', '调整这个位置']);
    expect(sent.content_blocks.filter(block => block.type === 'image').map(block => block.payload.annotation_id))
      .toEqual(['first', 'first', 'second', 'second']);
  });

  test('stages multiple selections, removes one, then sends the remaining screenshot pairs in one message', async () => {
    const frame = await openGatewayAppInSidebar();
    const page = { path: '/board', revision: 'r1' };
    const connect = await followupReady(frame, page);
    await act(async () => typeDraft(composerInput(), '原聊天草稿'));
    await followupCapture(frame, connect, page, 'first', '调整标题');
    expect(container.querySelector('[aria-label="批注应用"]').getAttribute('aria-pressed')).toBe('true');
    await followupCapture(frame, connect, page, 'discard', '不再调整');
    const otherRect = { x: .5, y: .5, width: .25, height: .25 };
    screenshotRequest.mockResolvedValueOnce(screenshotPair(otherRect));
    await followupCapture(frame, connect, page, 'last', '移动按钮', otherRect);
    expect(draftCards()).toHaveLength(3);
    await act(async () => container.querySelector('[aria-label="删除批注 2"]').click());
    expect(draftCards().map(card => card.querySelector('p').textContent)).toEqual(['调整标题', '移动按钮']);
    expect(draftCards().map(card => card.querySelector('img').src)).toEqual([fakeJPEG(112, 80), fakeJPEG(232, 182)]);
    expect(composerInput().value).toBe('');
    await act(async () => typeDraft(composerInput(), '请保留原有配色'));
    expect(api.uploadFile).not.toHaveBeenCalled();
    expect(api.sendArtifactAnnotations).not.toHaveBeenCalled();

    await sendAnnotationDrafts(2);
    expect(api.uploadFile).toHaveBeenCalledTimes(4);
    expect(api.sendArtifactAnnotations).toHaveBeenCalledTimes(1);
    const [request] = api.sendArtifactAnnotations.mock.calls[0];
    expect(request.gateway_annotations.annotations).toMatchObject([
      { id: 'first', body: '调整标题', target: { element_id: 'submit-first' } },
      { id: 'last', body: '移动按钮', target: { element_id: 'submit-last' } },
    ]);
    expect(request.open_ref).toBe('aob_A'.padEnd(40, 'x'));
    expect(request.content).toBe('请保留原有配色');
    expect(request.content_blocks).toMatchObject([
      { type: 'text', text: request.content },
      { type: 'image', payload: { annotation_id: 'first', screenshot_role: 'full' } },
      { type: 'image', payload: { annotation_id: 'first', screenshot_role: 'crop', width: 112 } },
      { type: 'image', payload: { annotation_id: 'last', screenshot_role: 'full' } },
      { type: 'image', payload: { annotation_id: 'last', screenshot_role: 'crop', width: 232 } },
    ]);
    expect(api.sendMessage).not.toHaveBeenCalled();
    expect(draftCards()).toHaveLength(0);
    expect(composerInput().value).toBe('原聊天草稿');
  });

  test('returning to a parked application restores its unsent selections without a relaunch', async () => {
    const frame = await openGatewayAppInSidebar();
    const page = { path: '/board' };
    const connect = await followupReady(frame, page);
    await followupCapture(frame, connect, page, 'before', '上次的建议');
    await mountTopic(root, 'p2p_1_3');
    expect(draftCards()).toHaveLength(0);
    expect(api.uploadFile).not.toHaveBeenCalled();
    await mountTopic(root, 'p2p_1_2');
    await act(async () => { await flushPromises(); });
    expect(activeGatewayFrame(container)).toBe(frame);
    expect(api.requestArtifactLaunch).toHaveBeenCalledTimes(1);
    expect(draftCards()[0].textContent).toContain('上次的建议');
    await sendAnnotationDrafts();
    expect(api.sendArtifactAnnotations.mock.calls[0][0].content).toBe('上次的建议');
  });

  test.each([false, true])('returning to a parked app restores the unfinished editor (editing: %s)', async editing => {
    const frame = await openGatewayAppInSidebar();
    const page = { path: '/board' };
    const connect = await followupReady(frame, page);
    await followupCapture(frame, connect, page, 'original', editing ? '原建议' : '');
    if (editing) await act(async () => container.querySelector('[aria-label="编辑批注 1"]').click());
    const editor = () => document.querySelector('.gateway-annotation-popover textarea');
    await act(async () => typeDraft(editor(), '还没有保存的评论'));
    await mountTopic(root, 'p2p_1_3');
    expect(editor()).toBeNull();
    await mountTopic(root, 'p2p_1_2');
    expect(activeGatewayFrame(container)).toBe(frame);
    const next = await followupReady(frame, page, true);
    expect(next.session_id).not.toBe(connect.session_id);
    expect(editor()?.value).toBe('还没有保存的评论');
    if (!editing) {
      expect(document.querySelector('.gateway-annotation-popover-actions button:last-child').disabled).toBe(true);
      await followupCapture(frame, next, page, 'fresh');
      expect(editor().value).toBe('还没有保存的评论');
    }
    await act(async () => document.querySelector('.gateway-annotation-popover-actions button:last-child').click());
    expect(draftCards()).toHaveLength(1);
    expect(api.uploadFile).not.toHaveBeenCalled();
    await sendAnnotationDrafts();
    expect(api.sendArtifactAnnotations.mock.calls[0][0].gateway_annotations.annotations[0]).toMatchObject({
      id: editing ? 'original' : 'fresh', body: '还没有保存的评论',
    });
  });

  test('a slow upload in another task cannot lock the current application or send to it', async () => {
    let complete;
    api.uploadFile.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    const first = await openGatewayAppInSidebar();
    const page = { path: '/board' };
    await followupCapture(first, await followupReady(first, page), page, 'first', '任务 A');
    await sendAnnotationDrafts();
    expect(api.uploadFile).toHaveBeenCalledTimes(1);
    const second = await openGatewayAppInSidebar('p2p_1_3');
    await followupCapture(second, await followupReady(second, page), page, 'second', '任务 B');
    expect(draftCards()).toHaveLength(1);
    await sendAnnotationDrafts();
    await act(async () => {
      complete({ file_key: 'old.jpg', url: '/uploads/images/old.jpg', size: 4, mime_type: 'image/jpeg' });
      await flushPromises();
    });
    expect(api.sendArtifactAnnotations).toHaveBeenCalledTimes(1);
    expect(api.sendArtifactAnnotations.mock.calls[0][0]).toMatchObject({
      content: '任务 B', open_ref: 'aob_B'.padEnd(40, 'x'),
    });
    expect(draftCards()).toHaveLength(0);
    expect(api.uploadFile).toHaveBeenCalledTimes(3);
    await mountTopic(root, 'p2p_1_2');
    await sendAnnotationDrafts();
    expect(api.uploadFile.mock.calls.map(([file]) => file.name)).toEqual([
      'gateway-full.jpg', 'gateway-full.jpg', 'gateway-crop.jpg', 'gateway-crop.jpg',
    ]);
    expect(api.sendArtifactAnnotations).toHaveBeenCalledTimes(2);
    expect(api.sendArtifactAnnotations.mock.calls[1][0]).toMatchObject({
      content: '任务 A', open_ref: 'aob_A'.padEnd(40, 'x'),
      content_blocks: [{ type: 'text' }, { payload: { file_key: 'old.jpg' } }, { payload: { screenshot_role: 'crop' } }],
    });
  });

  test.each([['a', 33000], ['中', 11000], ['"', 16500]])('checks the whole batch before uploading or submitting a long note (%s)', async (char, count) => {
    const frame = await openGatewayAppInSidebar();
    const page = { path: '/board' };
    const connect = await followupReady(frame, page);
    await followupCapture(frame, connect, page, 'text');
    await act(async () => document.querySelector('.gateway-annotation-evidence-toggle').click());
    await act(async () => document.querySelector('.gateway-annotation-screenshots input[type="checkbox"]').click());
    await submitInline('第一条仅文字');
    await followupCapture(frame, connect, page, 'photo', '第二条有截图');
    await act(async () => typeDraft(composerInput(), char.repeat(count)));
    await sendAnnotationDrafts(2);
    expect(api.uploadFile).not.toHaveBeenCalled();
    expect(api.sendArtifactAnnotations).not.toHaveBeenCalled();
    expect(container.querySelector('.v3-composer [role="alert"]').textContent).toContain('缩短');
    expect(draftCards()).toHaveLength(2);
    await act(async () => typeDraft(composerInput(), '短说明'));
    await sendAnnotationDrafts(2);
    expect(api.uploadFile).toHaveBeenCalledTimes(2);
    expect(api.sendArtifactAnnotations).toHaveBeenCalledTimes(1);
    expect(api.sendArtifactAnnotations.mock.calls[0][0].content_blocks).toMatchObject([
      { type: 'text', text: '短说明' },
      { payload: { annotation_id: 'photo', screenshot_role: 'full' } },
      { payload: { annotation_id: 'photo', screenshot_role: 'crop' } },
    ]);
  });

  test('opening a different application card asks before retiring a draft and keeps A on cancel', async () => {
    const other = { id: 'other', title: '应用 B', url: APP_ORIGIN + '/other/', agent_uid: 2, status: 'ready' };
    api.getAgents.mockResolvedValue({ agents: [{ uid: 2, topic_id: 'p2p_1_2', relation: 'friend',
      is_bot: true, account_type: 'bot', cloud_artifacts_enabled: true }] });
    api.getMessages.mockResolvedValue({ messages: [{
      id: 722, from_uid: 2, content: other.url, created_at: '2026-10-08T00:00:00Z',
    }] });
    const list = api.listArtifactApps.getMockImplementation();
    api.listArtifactApps.mockImplementation((uid, options) => uid === 2
      ? Promise.resolve({ apps: [other] }) : list(uid, options));
    const frame = await openGatewayAppInSidebar();
    const page = { path: '/board' };
    await followupCapture(frame, await followupReady(frame, page), page, 'stay', '先改标题');
    const clickCard = () => act(async () => {
      container.querySelector('.mock-open-artifact-app').click();
      await flushPromises();
    });
    feedbackConfirm.mockResolvedValueOnce(false);
    await clickCard();
    expect(feedbackConfirm).toHaveBeenCalledTimes(1);
    expect(api.requestArtifactLaunch).toHaveBeenCalledTimes(1);
    expect(api.revokeArtifactOpenBinding).not.toHaveBeenCalled();
    expect(activeGatewayFrame(container)).toBe(frame);
    expect(draftCards()[0].textContent).toContain('先改标题');
    feedbackConfirm.mockResolvedValueOnce(true);
    api.requestArtifactLaunch.mockResolvedValueOnce({ launch_url: other.url });
    await clickCard();
    expect(api.requestArtifactLaunch).toHaveBeenLastCalledWith({ app: 'other', topic_id: 'p2p_1_2' });
    expect(activeGatewayFrame(container).src).toBe(other.url);
    expect(api.revokeArtifactOpenBinding).toHaveBeenCalledTimes(1);
    expect(draftCards()).toHaveLength(0);
  });

  async function openAppWithDraftAndFile() {
    api.getMessages.mockResolvedValueOnce({ messages: [{
      id: 30, from_uid: 2, content: 'report.html', created_at: '2026-06-12T00:00:00Z',
      content_blocks: [{ type: 'file', payload: { name: 'report.html', url: '/uploads/files/report.html', mime_type: 'text/html' } }],
    }] });
    const frame = await openGatewayAppInSidebar();
    const page = { path: '/board' };
    await followupCapture(frame, await followupReady(frame, page), page, 'stay', '保留这条批注');
    return frame;
  }

  const openFile = () => act(async () => {
    container.querySelector('.mock-open-preview').click();
    await flushPromises();
  });

  test('opening a chat file must not discard application annotations without confirmation', async () => {
    const frame = await openAppWithDraftAndFile();
    feedbackConfirm.mockResolvedValueOnce(false);
    await openFile();
    expect(frame.isConnected).toBe(true);
    expect(draftCards()[0].textContent).toContain('保留这条批注');
    expect(feedbackConfirm).toHaveBeenCalledTimes(1);
    feedbackConfirm.mockResolvedValueOnce(true);
    await openFile();
    expect(container.querySelector('.mock-file-preview')).not.toBeNull();
    expect(frame.isConnected).toBe(false);
    expect(api.uploadFile).not.toHaveBeenCalled();
  });

  test('a late confirmation cannot replace another conversation or discard the parked draft', async () => {
    const frame = await openAppWithDraftAndFile();
    let answer;
    feedbackConfirm.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
    await openFile();
    await mountTopic(root, 'p2p_1_3');
    await act(async () => { answer(true); await flushPromises(); });
    expect(container.querySelector('.mock-file-preview')).toBeNull();
    await mountTopic(root, 'p2p_1_2');
    expect(activeGatewayFrame(container)).toBe(frame);
    expect(draftCards()[0].textContent).toContain('保留这条批注');
  });

  test('a chat file cannot replace the app during an upload', async () => {
    const frame = await openAppWithDraftAndFile();
    let fail;
    api.uploadFile.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    await sendAnnotationDrafts();
    await openFile();
    expect(activeGatewayFrame(container)).toBe(frame);
    expect(feedbackConfirm).not.toHaveBeenCalled();
    expect(feedbackNotify).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('正在发送批注') }));
    await act(async () => { fail(new Error('断开')); await flushPromises(); });
    expect(draftCards()[0].textContent).toContain('保留这条批注');
  });

  test('the cloud picker waits before changing apps or switching to the file list', async () => {
    const frame = await openAppWithDraftAndFile();
    const pick = (requestId, app) => mountTopic(root, 'p2p_1_2', {
      cloudArtifactsRequest: { agentUid: 7, requestId, initialTab: app ? 'gateway' : 'files', app },
    });
    await pick(1, { id: 'saturday-demo', url: APP_ORIGIN + '/saturday-demo/' });
    expect(feedbackConfirm).not.toHaveBeenCalled();
    feedbackConfirm.mockResolvedValueOnce(false);
    await pick(2, { id: 'other', url: APP_ORIGIN + '/other/' });
    expect(feedbackConfirm).toHaveBeenCalledTimes(1);
    expect(api.requestArtifactLaunch).toHaveBeenCalledTimes(1);
    expect(activeGatewayFrame(container)).toBe(frame);
    expect(draftCards()).toHaveLength(1);
    feedbackConfirm.mockResolvedValueOnce(true);
    await pick(3);
    expect(frame.isConnected).toBe(false);
    expect(api.revokeArtifactOpenBinding).toHaveBeenCalledTimes(1);
    expect(draftCards()).toHaveLength(0);
    await act(async () => container.querySelector('[aria-label="关闭侧栏"]').click());
    expect(container.querySelector('.cloud-artifacts-panel')).toBeNull();
    expect(feedbackConfirm).toHaveBeenCalledTimes(2);
  });

  test('return, refresh and close all guard unsent application drafts', async () => {
    const frame = await openGatewayAppInSidebar();
    const page = { path: '/board' };
    const connect = await followupReady(frame, page);
    await followupCapture(frame, connect, page, 'stay', '保留这条批注');
    for (const selector of ['.cloud-artifacts-gateway-heading button', 'button[aria-label="刷新应用"]', 'button[aria-label="关闭侧栏"]']) {
      feedbackConfirm.mockResolvedValueOnce(false);
      await act(async () => { container.querySelector(selector).click(); await flushPromises(); });
      expect(feedbackConfirm).toHaveBeenLastCalledWith(expect.objectContaining({ title: '放弃未发送的批注？' }));
      expect(draftCards()).toHaveLength(1);
      expect(activeGatewayFrame(container)).toBe(frame);
    }
    feedbackConfirm.mockResolvedValueOnce(true);
    await act(async () => { container.querySelector('.cloud-artifacts-gateway-heading button').click(); await flushPromises(); });
    expect(draftCards()).toHaveLength(0);
    expect(frame.isConnected).toBe(false);
    expect(api.uploadFile).not.toHaveBeenCalled();
    expect(api.sendArtifactAnnotations).not.toHaveBeenCalled();
  });

  test('sends four selections together and retries the entire message without uploading again', async () => {
    api.sendArtifactAnnotations.mockRejectedValueOnce(new Error('连接断开'));
    const frame = await openGatewayAppInSidebar();
    const page = { path: '/board' };
    const connect = await followupReady(frame, page);
    const ids = ['one', 'two', 'three', 'four'];
    for (const id of ids) await followupCapture(frame, connect, page, id, '修改 ' + id);
    await act(async () => typeDraft(composerInput(), '统一字号'));
    await sendAnnotationDrafts(4);
    expect(api.uploadFile).toHaveBeenCalledTimes(8);
    expect(api.sendArtifactAnnotations).toHaveBeenCalledTimes(1);
    const [request] = api.sendArtifactAnnotations.mock.calls[0];
    expect(request.content).toBe('统一字号');
    expect(request.gateway_annotations.annotations.map(note => note.id)).toEqual(ids);
    expect(request.content_blocks.slice(1).map(block => block.payload.annotation_id)).toEqual(ids.flatMap(id => [id, id]));
    expect(draftCards()).toHaveLength(4);
    expect(composerInput().value).toBe('统一字号');
    await sendAnnotationDrafts(4);
    expect(api.sendArtifactAnnotations).toHaveBeenCalledTimes(2);
    expect(api.sendArtifactAnnotations.mock.calls[1][0]).toEqual(request);
    expect(api.uploadFile).toHaveBeenCalledTimes(8);
    expect(api.sendMessage).not.toHaveBeenCalled();
    expect(draftCards()).toHaveLength(0);
  });

  test('never publishes the first selection when a later upload fails and only retries missing uploads', async () => {
    const frame = await openGatewayAppInSidebar();
    const page = { path: '/board' };
    const connect = await followupReady(frame, page);
    await followupCapture(frame, connect, page, 'one', '第一处');
    await followupCapture(frame, connect, page, 'two', '第二处');
    const upload = api.uploadFile.getMockImplementation();
    api.uploadFile.mockImplementationOnce(upload).mockImplementationOnce(upload).mockRejectedValueOnce(new Error('上传中断'));
    await sendAnnotationDrafts(2);
    expect(api.uploadFile).toHaveBeenCalledTimes(3);
    expect(api.sendArtifactAnnotations).not.toHaveBeenCalled();
    expect(draftCards()).toHaveLength(2);
    await sendAnnotationDrafts(2);
    expect(api.uploadFile).toHaveBeenCalledTimes(5);
    expect(api.sendArtifactAnnotations).toHaveBeenCalledTimes(1);
    expect(api.sendArtifactAnnotations.mock.calls[0][0].gateway_annotations.annotations).toHaveLength(2);
    expect(draftCards()).toHaveLength(0);
  });

  test('sends four text-only app comments as one message without a common note', async () => {
    const frame = await openGatewayAppInSidebar();
    const page = { path: '/board' };
    const connect = await followupReady(frame, page);
    const ids = ['one', 'two', 'three', 'four'];
    for (const id of ids) {
      await followupCapture(frame, connect, page, id);
      await act(async () => document.querySelector('.gateway-annotation-evidence-toggle').click());
      await act(async () => document.querySelector('.gateway-annotation-screenshots input[type="checkbox"]').click());
      await submitInline('修改 ' + id);
    }
    await sendAnnotationDrafts(4);
    expect(api.sendArtifactAnnotations).toHaveBeenCalledTimes(1);
    const [request] = api.sendArtifactAnnotations.mock.calls[0];
    expect(request.content).toBe('应用标注 · 4 处');
    expect(request.gateway_annotations.annotations.map(note => note.body)).toEqual(ids.map(id => '修改 ' + id));
    expect(request.content_blocks).toBeUndefined();
    expect(api.uploadFile).not.toHaveBeenCalled();
    expect(draftCards()).toHaveLength(0);
  });

  test('a failed draft retains its comment and retry id until the comment is edited', async () => {
    api.sendArtifactAnnotations.mockRejectedValueOnce(new Error('网络故障'));
    api.sendArtifactAnnotations.mockRejectedValueOnce(new Error('网络故障'));
    const frame = await openGatewayAppInSidebar(); const page = { path: '/board' };
    const connect = await followupReady(frame, page); await followupCapture(frame, connect, page);
    await submitInline('原评论');
    await sendAnnotationDrafts();
    expect(draftCards()[0].textContent).toContain('原评论');
    expect(container.querySelector('.v3-composer [role="alert"]').textContent).toContain('网络故障');
    await sendAnnotationDrafts();
    expect(api.sendArtifactAnnotations.mock.calls[1][0].client_msg_id).toBe(api.sendArtifactAnnotations.mock.calls[0][0].client_msg_id);
    await act(async () => container.querySelector('[aria-label="编辑批注 1"]').click());
    expect(document.querySelector('.gateway-annotation-popover textarea').value).toBe('原评论');
    expect(document.querySelector('.gateway-annotation-popover-actions button:last-child').textContent).toBe('保存修改');
    await submitInline('新评论');
    expect(draftCards()).toHaveLength(1);
    expect(draftCards()[0].textContent).toContain('新评论');
    expect(api.sendArtifactAnnotations).toHaveBeenCalledTimes(2);
    await sendAnnotationDrafts();
    expect(api.sendArtifactAnnotations.mock.calls[2][0].client_msg_id).not.toBe(api.sendArtifactAnnotations.mock.calls[0][0].client_msg_id);
    expect(api.sendArtifactAnnotations.mock.calls[2][0].gateway_annotations.annotations[0].body).toBe('新评论');
    expect(api.uploadFile).toHaveBeenCalledTimes(2);
    expect(api.sendMessage).not.toHaveBeenCalled();
  });

  test('region select positions clamped popover and Enter stays multiline; Escape cancels', async () => {
    const frame = await openGatewayAppInSidebar(); const page = { path: '/board' };
    frame.getBoundingClientRect = () => ({ left: 900, top: 650, width: 600, height: 500 });
    const connect = await followupReady(frame, page);
    await act(async () => container.querySelector('[aria-label="批注应用"]').click());
    await act(async () => sdkMessage(frame, { type: 'catsco.gateway.annotation.target.v1',
      contract_version: 'catsco.gateway-annotation-bridge.v1', session_id: connect.session_id, page,
      selection: { id: 'region', kind: 'region', label: '', target: {
        rect: { x: .8, y: .8, width: .1, height: .1 }, coordinate_space: 'viewport',
        viewport: { width: 600, height: 500, scroll_x: 0, scroll_y: 0 } } } }));
    const popup = document.querySelector('.gateway-annotation-popover');
    expect(popup).not.toBeNull();
    expect(parseFloat(popup.style.left)).toBeGreaterThanOrEqual(908);
    expect(parseFloat(popup.style.left) + parseFloat(popup.style.width)).toBeLessThanOrEqual(window.innerWidth - 8);
    const editor = popup.querySelector('textarea');
    await act(async () => { typeDraft(editor, '多行\n评论'); Simulate.keyDown(editor, { key: 'Enter' }); });
    expect(api.sendArtifactAnnotations).not.toHaveBeenCalled();
    await act(async () => Simulate.keyDown(editor, { key: 'Escape' }));
    expect(document.querySelector('.gateway-annotation-popover')).toBeNull();
    expect(container.querySelector('.cloud-artifacts-panel')).not.toBeNull();
  });

  test('reload cancels the old capture and Cmd Enter stages a fresh selection on the same open', async () => {
    const frame = await openGatewayAppInSidebar(); const page = { path: '/board' };
    const first = await followupReady(frame, page); await followupCapture(frame, first, page);
    const second = await followupReady(frame, page);
    expect(document.querySelector('.gateway-annotation-popover')).toBeNull();
    expect(second.session_id).not.toBe(first.session_id);
    await followupCapture(frame, second, page);
    await act(async () => typeDraft(document.querySelector('.gateway-annotation-popover textarea'), '刷新后的评论'));
    await act(async () => {
      Simulate.keyDown(document.querySelector('.gateway-annotation-popover textarea'), { key: 'Enter', metaKey: true });
      await flushPromises();
    });
    expect(draftCards()[0].textContent).toContain('刷新后的评论');
    expect(api.uploadFile).not.toHaveBeenCalled();
    expect(api.sendArtifactAnnotations).not.toHaveBeenCalled();
    await sendAnnotationDrafts();
    expect(api.sendArtifactAnnotations.mock.calls[0][0].open_ref).toBe('aob_A'.padEnd(40, 'x'));
    expect(api.requestArtifactLaunch).toHaveBeenCalledTimes(1);
  });

  test('navigation and auth changes cancel stale editor; no fallback send', async () => {
    const frame = await openGatewayAppInSidebar(); const page = { path: '/board' };
    const connect = await followupReady(frame, page); await followupCapture(frame, connect, page);
    await act(async () => sdkMessage(frame, { type: 'catsco.gateway.annotation.page.v1',
      contract_version: 'catsco.gateway-annotation-bridge.v1', session_id: connect.session_id, page: { path: '/other' } }));
    expect(document.querySelector('.gateway-annotation-popover')).toBeNull();
    const second = await followupReady(frame, { path: '/other' });
    await followupCapture(frame, second, { path: '/other' });
    expect(document.querySelector('.gateway-annotation-popover')).not.toBeNull();
    const auth = await import('../auth-session');
    await act(async () => auth.setToken('refreshed-token'));
    expect(document.querySelector('.gateway-annotation-popover')).toBeNull();
    expect(api.sendArtifactAnnotations).not.toHaveBeenCalled(); expect(api.sendMessage).not.toHaveBeenCalled();
  });

  test('pending double send is suppressed and close/topic switch cannot post result to other topic', async () => {
    let finish; api.sendArtifactAnnotations.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const frame = await openGatewayAppInSidebar(); const page = { path: '/board' };
    const connect = await followupReady(frame, page); await followupCapture(frame, connect, page);
    await submitInline('绑定 A');
    await followupCapture(frame, connect, page, 'next', '留在 A');
    await sendAnnotationDrafts(2);
    const button = container.querySelector('.v3-send');
    expect(button.disabled).toBe(true);
    await act(async () => button.click());
    expect(api.sendArtifactAnnotations).toHaveBeenCalledTimes(1);
    await mountTopic(root, 'p2p_1_3');
    await act(async () => { finish({ seq_id: 999 }); await flushPromises(); });
    expect(container.querySelector('[data-message-id="999"]')).toBeNull();
    expect(document.querySelector('.gateway-annotation-popover')).toBeNull();
    expect(draftCards()).toHaveLength(0);
    expect(api.sendArtifactAnnotations).toHaveBeenCalledTimes(1);
    expect(api.uploadFile).toHaveBeenCalledTimes(4);
    expect(api.sendArtifactAnnotations.mock.calls[0][0].gateway_annotations.annotations.map(note => note.body))
      .toEqual(['绑定 A', '留在 A']);
    expect(api.sendArtifactAnnotations.mock.calls[0][0].open_ref).toBe('aob_A'.padEnd(40, 'x'));
  });

  test('expiry fails closed with editable comment retained; guest action disabled', async () => {
    const now = Date.now();
    api.requestArtifactLaunch.mockResolvedValueOnce({ launch_url: `${APP_ORIGIN}/saturday-demo/`,
      open_binding: { contract_version: 'catsco.artifact-open-binding.v1', open_ref: 'aob_expire_123456789012345',
        topic_id: 'p2p_1_2', agent_uid: 7, app_id: 'saturday-demo', app_origin: APP_ORIGIN,
        expires_at: new Date(now + 60000).toISOString() } });
    const frame = await openGatewayAppInSidebar(); const page = { path: '/board' };
    const connect = await followupReady(frame, page); await followupCapture(frame, connect, page);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 61000);
    await submitInline('过期评论');
    expect(api.sendArtifactAnnotations).not.toHaveBeenCalled();
    expect(document.querySelector('.gateway-annotation-popover textarea').value).toBe('过期评论');
    expect(document.querySelector('.gateway-annotation-popover [role="alert"]').textContent).toContain('失效');
    clock.mockRestore();
  });

  test('iframe Escape syncs header off and parent scroll preserves the comment', async () => {
    const frame = await openGatewayAppInSidebar(); const page = { path: '/board' };
    const connect = await followupReady(frame, page);
    await act(async () => container.querySelector('[aria-label="批注应用"]').click());
    expect(container.querySelector('[aria-label="批注应用"]').getAttribute('aria-pressed')).toBe('true');
    await act(async () => sdkMessage(frame, { type: 'catsco.gateway.annotation.mode.v1',
      contract_version: 'catsco.gateway-annotation-bridge.v1', session_id: connect.session_id, mode: 'off', page }));
    expect(container.querySelector('[aria-label="批注应用"]').getAttribute('aria-pressed')).toBe('false');
    await followupCapture(frame, connect, page);
    await act(async () => typeDraft(document.querySelector('.gateway-annotation-popover textarea'), '滚动后保留'));
    await act(async () => window.dispatchEvent(new Event('scroll')));
    expect(document.querySelector('.gateway-annotation-popover textarea').value).toBe('滚动后保留');
  });

  test('rapid second selection only owns its own comment and old SDK token cannot revive capture', async () => {
    const frame = await openGatewayAppInSidebar(); const page = { path: '/board' };
    const connect = await followupReady(frame, page); await followupCapture(frame, connect, page, 'first');
    await act(async () => typeDraft(document.querySelector('.gateway-annotation-popover textarea'), 'unsent old input'));
    // The header toggle is the explicit cancel: the pending target is dropped
    // and nothing is sent for it.
    await act(async () => container.querySelector('[aria-label="批注应用"]').click());
    expect(document.querySelector('.gateway-annotation-popover')).toBeNull();
    expect(api.sendArtifactAnnotations).not.toHaveBeenCalled();
    // A fresh selection then owns only its own comment.
    await followupCapture(frame, connect, page, 'second');
    expect(document.querySelector('.gateway-annotation-popover textarea').value).toBe('');
    await submitInline('second only');
    // A target without viewport evidence must not reopen the popover while
    // select stays active (the pre-fix auto-off used to accept it).
    await act(async () => sdkMessage(frame, { type: 'catsco.gateway.annotation.target.v1',
      contract_version: 'catsco.gateway-annotation-bridge.v1', session_id: connect.session_id, page,
      selection: { id: 'stale', kind: 'element', target: { element_id: 'old' } } }));
    expect(document.querySelector('.gateway-annotation-popover')).toBeNull();
    await sendAnnotationDrafts();
    expect(api.sendArtifactAnnotations.mock.calls[0][0].gateway_annotations.annotations[0].id).toBe('second');
  });

  test('guest viewer explains the annotation restriction without entering selection mode', async () => {
    api.requestArtifactLaunch.mockRejectedValueOnce(new Error('guest'));
    await openGatewayAppInSidebar();
    const button = container.querySelector('[aria-label="批注应用"]');
    expect(button.title).toBe('查看批注限制');
    await act(async () => button.click());
    expect(container.querySelector('.cloud-artifacts-annotation-note [role="status"]')?.textContent)
      .toContain('会话绑定不可用');
    expect(button.getAttribute('aria-pressed')).toBe('false');
    expect(container.querySelector('[data-annotation-mode]')).toBeNull();
  });

  test('shows full/crop previews and submits exactly owned images with comment', async () => {
    const frame = await openGatewayAppInSidebar(); const page = { path: '/board', revision: 'r1' };
    const connect = await followupReady(frame, page); await followupCapture(frame, connect, page);
    expect(document.querySelector('img[alt="应用视口截图"]').src).toBe(jpeg);
    expect(document.querySelector('img[alt="选区截图"]').src).toBe(fakeJPEG(112, 80));
    await submitInline('看截图调整');
    expect(api.uploadFile).not.toHaveBeenCalled();
    await sendAnnotationDrafts();
    expect(api.uploadFile).toHaveBeenCalledTimes(2);
    expect(api.uploadFile.mock.calls.map(([file, type]) => [file.name, type])).toEqual([
      ['gateway-full.jpg', 'image'], ['gateway-crop.jpg', 'image'],
    ]);
    expect(api.uploadFile.mock.calls.map(([file]) => file.size)).toEqual([23, 23]);
    const payload = api.sendArtifactAnnotations.mock.calls[0][0];
    expect(payload.content).toBe('看截图调整');
    expect(payload.content_blocks).toEqual([
      { type: 'text', text: '看截图调整' },
      { type: 'image', payload: { url: '/uploads/images/gateway-full.jpg', file_key: 'gateway-full.jpg',
        name: 'gateway-full.jpg', mime_type: 'image/jpeg', size: 23, width: 800, height: 600, screenshot_role: 'full' } },
      { type: 'image', payload: { url: '/uploads/images/gateway-crop.jpg', file_key: 'gateway-crop.jpg',
        name: 'gateway-crop.jpg', mime_type: 'image/jpeg', size: 23, width: 112, height: 80, screenshot_role: 'crop' } },
    ]);
    expect(JSON.stringify(payload.gateway_annotations)).not.toContain('data:image');
    expect(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1')).toBeNull();
  });

  test('send failure retains previews and retry reuses upload references and message id', async () => {
    api.sendArtifactAnnotations.mockRejectedValueOnce(new Error('lost response'));
    const frame = await openGatewayAppInSidebar(); const page = { path: '/board' };
    const connect = await followupReady(frame, page); await followupCapture(frame, connect, page);
    await submitInline('截图重试');
    await sendAnnotationDrafts();
    expect(draftCards()[0].querySelector('img').src).toBe(fakeJPEG(112, 80));
    await act(async () => container.querySelector('[aria-label="编辑批注 1"]').click());
    expect(document.querySelectorAll('.gateway-annotation-screenshots img')).toHaveLength(2);
    expect(document.querySelector('.gateway-annotation-popover textarea').value).toBe('截图重试');
    expect(screenshotRequest).toHaveBeenCalledTimes(1);
    const first = api.sendArtifactAnnotations.mock.calls[0][0];
    await submitInline('截图重试');
    await sendAnnotationDrafts();
    expect(api.uploadFile).toHaveBeenCalledTimes(2);
    expect(api.sendArtifactAnnotations.mock.calls[1][0]).toEqual(first);
  });

  test('automatically resumes a 429 upload in the sidebar, retaining the full screenshot receipt', async () => {
    api.uploadFile.mockResolvedValueOnce({ file_key: 'full.jpg', url: '/uploads/images/full.jpg', size: 4 })
      .mockRejectedValueOnce({ status: 429, data: { retry_after_seconds: 1 } });
    const frame = await openGatewayAppInSidebar(); const page = { path: '/board' };
    const connect = await followupReady(frame, page); await followupCapture(frame, connect, page);
    await submitInline('调整侧栏');
    vi.useFakeTimers();
    await sendAnnotationDrafts();
    await act(async () => vi.advanceTimersByTimeAsync(999));
    expect(api.uploadFile).toHaveBeenCalledTimes(2);
    expect(api.sendArtifactAnnotations).not.toHaveBeenCalled();
    expect(draftCards()).toHaveLength(1);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(api.uploadFile.mock.calls.map(([file]) => file.name)).toEqual(['gateway-full.jpg', 'gateway-crop.jpg', 'gateway-crop.jpg']);
    expect(api.sendArtifactAnnotations).toHaveBeenCalledTimes(1);
    expect(api.sendArtifactAnnotations.mock.calls[0][0].content_blocks[1].payload.file_key).toBe('full.jpg');
    expect(draftCards()).toHaveLength(0);
  });

  test('partial upload failure caches full and retries only crop', async () => {
    api.uploadFile.mockResolvedValueOnce({ file_key: 'full.jpg', url: '/uploads/images/full.jpg', size: 4, mime_type: 'image/jpeg' });
    api.uploadFile.mockRejectedValueOnce(new Error('crop upload failed'));
    const frame = await openGatewayAppInSidebar(); const page = { path: '/board' };
    const connect = await followupReady(frame, page); await followupCapture(frame, connect, page);
    await submitInline('两张图');
    await sendAnnotationDrafts();
    expect(api.sendArtifactAnnotations).not.toHaveBeenCalled();
    expect(draftCards()[0].textContent).toContain('两张图');
    await sendAnnotationDrafts();
    expect(api.uploadFile.mock.calls.map(([file]) => file.name)).toEqual(['gateway-full.jpg', 'gateway-crop.jpg', 'gateway-crop.jpg']);
    expect(api.sendArtifactAnnotations.mock.calls[0][0].content_blocks[1].payload.file_key).toBe('full.jpg');
  });

  test('upload failure can explicitly retry without screenshots while preserving the comment', async () => {
    api.uploadFile.mockRejectedValueOnce(new Error('upload offline'));
    const frame = await openGatewayAppInSidebar(); const page = { path: '/board' };
    const connect = await followupReady(frame, page); await followupCapture(frame, connect, page);
    await submitInline('保留这条建议');
    await sendAnnotationDrafts();
    expect(api.sendArtifactAnnotations).not.toHaveBeenCalled();
    await act(async () => container.querySelector('[aria-label="编辑批注 1"]').click());
    await act(async () => document.querySelector('.gateway-annotation-screenshots input').click());
    await submitInline('保留这条建议');
    await sendAnnotationDrafts();
    expect(api.uploadFile).toHaveBeenCalledTimes(1);
    expect(api.sendArtifactAnnotations.mock.calls[0][0].content).toBe('保留这条建议');
    expect(api.sendArtifactAnnotations.mock.calls[0][0].content_blocks).toBeUndefined();
  });

  test('distinguishes deliberate privacy masks from a failed or incomplete capture', async () => {
    screenshotRequest.mockResolvedValueOnce({ ...screenshotPair(), warnings: ['sensitive-content-masked'] });
    const frame = await openGatewayAppInSidebar();
    const page = { path: '/board' };
    const connect = await followupReady(frame, page);
    await followupCapture(frame, connect, page);
    const toggle = document.querySelector('.gateway-annotation-evidence-toggle');
    expect(toggle.textContent).toBe('已遮挡输入内容 · 查看');
    await act(async () => toggle.click());
    expect(document.querySelector('.gateway-annotation-screenshots [role="status"]').textContent).toContain('敏感输入');
  });

  test('partial capture warnings render human Chinese, never raw codes', async () => {
    screenshotRequest.mockResolvedValueOnce({ ...screenshotPair(), warnings: ['cross-origin-image', 'sensitive-content-masked'] });
    const frame = await openGatewayAppInSidebar(); const page = { path: '/board' };
    const connect = await followupReady(frame, page); await followupCapture(frame, connect, page);
    const toggle = document.querySelector('.gateway-annotation-evidence-toggle');
    expect(toggle.textContent).toBe('截图可能不完整');
    await act(async () => toggle.click());
    const note = document.querySelector('.gateway-annotation-screenshots [role="status"]').textContent;
    expect(note).toContain('其他站点');
    expect(note).toContain('敏感输入');
    expect(note).not.toContain('cross-origin-image');
    await submitInline('带提示');
    await sendAnnotationDrafts();
    expect(api.sendArtifactAnnotations).toHaveBeenCalledTimes(1);
  });

  test('capture failure requires explicit text only, no automatic fallback', async () => {
    screenshotRequest.mockRejectedValueOnce(new Error('renderer unavailable'));
    const frame = await openGatewayAppInSidebar(); const page = { path: '/board' };
    const connect = await followupReady(frame, page); await followupCapture(frame, connect, page);
    await submitInline('仍想发送');
    expect(draftCards()).toHaveLength(0);
    expect(api.sendArtifactAnnotations).not.toHaveBeenCalled();
    expect(document.querySelector('.gateway-annotation-popover [role="alert"]').textContent).toContain('renderer unavailable');
    await act(async () => document.querySelector('.gateway-annotation-screenshots input').click());
    await submitInline('仅文字');
    await sendAnnotationDrafts();
    expect(api.uploadFile).not.toHaveBeenCalled();
    expect(api.sendArtifactAnnotations.mock.calls[0][0].content_blocks).toBeUndefined();
  });

  test('a failed queued add preserves the comment and requires confirmation after retry', async () => {
    let rejectCapture;
    screenshotRequest.mockImplementationOnce(() => new Promise((_, reject) => { rejectCapture = reject; }));
    const frame = await openGatewayAppInSidebar(); const page = { path: '/board' };
    const connect = await followupReady(frame, page);
    const input = await followupCapture(frame, connect, page, 'slow', '调整间距');
    await act(async () => { rejectCapture(new Error('截取失败')); await flushPromises(); });
    expect(input.value).toBe('调整间距');
    expect(draftCards()).toHaveLength(0);
    await act(async () => document.querySelector('.gateway-annotation-popover .file-annotation-retry').click());
    expect(draftCards()).toHaveLength(0);
    await act(async () => document.querySelector('.gateway-annotation-popover-actions button:last-child').click());
    expect(draftCards()).toHaveLength(1);
    expect(api.sendArtifactAnnotations).not.toHaveBeenCalled();
  });

  test('retyping, canceling, or receiving a partial screenshot never stages an unconfirmed note', async () => {
    const frame = await openGatewayAppInSidebar(); const page = { path: '/board' };
    const connect = await followupReady(frame, page);
    for (const id of ['edit', 'cancel', 'partial']) {
      let finish;
      screenshotRequest.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      const input = await followupCapture(frame, connect, page, id);
      await act(async () => typeDraft(input, '原内容'));
      await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true })));
      expect(document.querySelector('.gateway-annotation-popover-actions button:last-child').textContent).toBe('添加中…');
      const cancel = () => document.querySelector('.gateway-annotation-popover [aria-label="取消批注"]').click();
      if (id === 'edit') await act(async () => typeDraft(input, '新内容'));
      if (id === 'cancel') await act(async () => cancel());
      if (id !== 'partial') expect(frame.style.pointerEvents).toBe('');
      await act(async () => {
        finish({ ...screenshotPair(), warnings: id === 'partial' ? ['cross-origin-image'] : [] });
        await flushPromises();
      });
      expect(draftCards()).toHaveLength(0);
      if (id === 'edit') expect(input.value).toBe('新内容');
      if (id === 'partial') expect(document.querySelector('.gateway-annotation-screenshots').hidden).toBe(false);
      if (id !== 'cancel') await act(async () => cancel());
    }
    expect(api.sendArtifactAnnotations).not.toHaveBeenCalled();
  });

  test('same-path scroll invalidation preserves comment, blocks stale send and recovers on reselect', async () => {
    let complete;
    screenshotRequest.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    const frame = await openGatewayAppInSidebar(); const page = { path: '/board', revision: 'r1' };
    const connect = await followupReady(frame, page); await followupCapture(frame, connect, page);
    await submitInline('不要丢失这段建议');
    await act(async () => sdkMessage(frame, { type: 'catsco.gateway.annotation.page.v1',
      contract_version: 'catsco.gateway-annotation-bridge.v1', session_id: connect.session_id, page }));
    expect(document.querySelector('.gateway-annotation-popover textarea').value).toBe('不要丢失这段建议');
    expect(document.querySelector('.gateway-annotation-popover [role="alert"]').textContent).toContain('重新选择');
    await act(async () => { complete?.(screenshotPair()); await flushPromises(); });
    expect(draftCards()).toHaveLength(0);
    await submitInline('不要丢失这段建议');
    expect(api.uploadFile).not.toHaveBeenCalled(); expect(api.sendArtifactAnnotations).not.toHaveBeenCalled();
    await act(async () => sdkMessage(frame, { type: 'catsco.gateway.annotation.target.v1',
      contract_version: 'catsco.gateway-annotation-bridge.v1', session_id: connect.session_id, page,
      selection: { id: 'reselected', kind: 'region', target: {
        rect: { x: .2, y: .3, width: .1, height: .08 }, coordinate_space: 'viewport',
        viewport: { width: 800, height: 600, scroll_x: 0, scroll_y: 100 } } } }));
    expect(document.querySelector('.gateway-annotation-popover textarea').value).toBe('不要丢失这段建议');
    await submitInline('不要丢失这段建议');
    await sendAnnotationDrafts();
    expect(api.sendArtifactAnnotations.mock.calls[0][0].gateway_annotations.annotations[0].id).toBe('reselected');
  });

  test('IME composition shortcuts cannot send or discard a comment', async () => {
    const frame = await openGatewayAppInSidebar(); const page = { path: '/board' };
    const connect = await followupReady(frame, page); await followupCapture(frame, connect, page);
    const editor = document.querySelector('.gateway-annotation-popover textarea');
    await act(async () => {
      typeDraft(editor, '正在输入');
      Simulate.keyDown(editor, { key: 'Enter', metaKey: true, nativeEvent: { isComposing: true } });
      await flushPromises();
    });
    expect(api.sendArtifactAnnotations).not.toHaveBeenCalled();
    await act(async () => Simulate.keyDown(editor, { key: 'Escape', nativeEvent: { isComposing: true } }));
    expect(document.querySelector('.gateway-annotation-popover textarea').value).toBe('正在输入');
  });

  test('navigation while capturing drops late pixels and blocks upload', async () => {
    let complete;
    screenshotRequest.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    const frame = await openGatewayAppInSidebar(); const page = { path: '/board' };
    const connect = await followupReady(frame, page); await followupCapture(frame, connect, page);
    expect(document.querySelector('.gateway-annotation-popover').textContent).toContain('正在生成截图…');
    await act(async () => sdkMessage(frame, { type: 'catsco.gateway.annotation.page.v1',
      contract_version: 'catsco.gateway-annotation-bridge.v1', session_id: connect.session_id, page: { path: '/new' } }));
    await act(async () => { complete?.(screenshotPair()); await flushPromises(); });
    expect(document.querySelector('.gateway-annotation-popover')).toBeNull();
    expect(api.uploadFile).not.toHaveBeenCalled(); expect(api.sendArtifactAnnotations).not.toHaveBeenCalled();
  });

  test('auth refresh during upload never submits stale screenshots', async () => {
    let complete;
    api.uploadFile.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    const frame = await openGatewayAppInSidebar(); const page = { path: '/board' };
    const connect = await followupReady(frame, page); await followupCapture(frame, connect, page);
    await submitInline('原登录');
    await sendAnnotationDrafts();
    const auth = await import('../auth-session');
    await act(async () => auth.setToken('new-auth'));
    await act(async () => { complete({ file_key: 'old.jpg', url: '/uploads/images/old.jpg', size: 4, mime_type: 'image/jpeg' }); await flushPromises(); });
    expect(api.uploadFile).toHaveBeenCalledTimes(1);
    expect(api.sendArtifactAnnotations).not.toHaveBeenCalled(); expect(api.sendMessage).not.toHaveBeenCalled();
  });


  test('REAL shared host: onSelection must not void the screenshot certificate', async () => {
    useRealScreenshotHost.current = true;
    const { createGatewayAnnotationHost, GATEWAY_HOST_CONNECT_TYPE } = await import('../gateway-annotations');
    const posted = [];
    const contentWindow = { postMessage: (data, origin) => posted.push({ data, origin }) };
    const binding = { frame: { contentWindow }, url: APP_ORIGIN, agentUid: 7, appId: 'saturday-demo' };
    let selected = null;
    const host = createGatewayAnnotationHost({ getBinding: () => binding,
      onSelection: (selection) => { selected = selection; } });
    expect(host.connect()).toBe(true);
    const connect = posted.find((p) => p.data?.type === GATEWAY_HOST_CONNECT_TYPE)?.data;
    expect(connect).toBeTruthy();
    host.handleWindowMessage({ origin: APP_ORIGIN, source: contentWindow, data: {
      type: 'catsco.gateway.annotation.ready.v1', contract_version: 'catsco.gateway-annotation-bridge.v1',
      session_id: connect.session_id, request_id: connect.request_id,
      capabilities: ['element', 'text', 'region'], screenshot_supported: true, page: { path: '/board' } } });
    expect(host.setMode('select')).toBe(true);
    const offsBefore = posted.filter((p) => p.data?.type === 'catsco.gateway.annotation.mode.v1'
      && p.data.mode === 'off').length;
    host.handleWindowMessage({ origin: APP_ORIGIN, source: contentWindow, data: {
      type: 'catsco.gateway.annotation.target.v1', contract_version: 'catsco.gateway-annotation-bridge.v1',
      session_id: connect.session_id, page: { path: '/board' },
      selection: { id: 'a1', kind: 'element', label: '',
        target: { element_id: 'submit-btn', rect: { x: 0.2, y: 0.3, width: 0.1, height: 0.08 },
          coordinate_space: 'viewport', viewport: { width: 800, height: 600, scroll_x: 0, scroll_y: 0 } } } } });
    expect(selected).toBeTruthy();
    // The integration bug: the UI exited select right after onSelection, which
    // made the very next screenshot request stale. The host must not exit on
    // its own, and the certificate must still be usable.
    expect(posted.filter((p) => p.data?.type === 'catsco.gateway.annotation.mode.v1'
      && p.data.mode === 'off')).toHaveLength(offsBefore);
    const outcome = await Promise.race([
      host.captureScreenshot({ selectionId: 'a1', page: { path: '/board' } }).then(() => 'resolved'),
      new Promise((resolve) => setTimeout(() => resolve('pending'), 50)),
    ]);
    expect(outcome).toBe('pending');
    expect(posted.some((p) => p.data?.type === 'catsco.gateway.annotation.screenshot.request.v1')).toBe(true);
    host.dispose();
    useRealScreenshotHost.current = false;
  });

});
  function fakeJPEG(width, height) {
    const raw = new Uint8Array([0xFF, 0xD8, 0xFF, 0xC0, 0x00, 0x11, 0x08,
      height >> 8, height & 0xFF, width >> 8, width & 0xFF, 0x03,
      0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xFF, 0xD9]);
    let binary = '';
    raw.forEach((byte) => { binary += String.fromCharCode(byte); });
    return `data:image/jpeg;base64,${btoa(binary)}`;
  }
  function screenshotPair() {
    return { screenshots: [
      { role: 'full', mime_type: 'image/jpeg', data_url: fakeJPEG(800, 600), width: 800, height: 600 },
      { role: 'crop', mime_type: 'image/jpeg', data_url: fakeJPEG(112, 80), width: 112, height: 80 },
    ], warnings: [] };
  }

describe('MessagesView legacy saved annotation regressions', () => {
  let container;
  let root;
  let wsHandler;
  let composerDraftStore;
  const APP_ORIGIN = 'https://artifact.catsco.cc';

  beforeEach(() => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.clear();
    sessionStorage.clear();
    composerDraftStore = createComposerDraftStore();
    artifactPreviewChannels.length = 0;
    vi.stubGlobal('BroadcastChannel', MockArtifactPreviewChannel);
    api.getMessages.mockResolvedValue({ messages: [] });
    api.getFriends.mockResolvedValue({ friends: [] });
    api.getAgents.mockResolvedValue({ agents: [] });
    api.getAgentQuota.mockResolvedValue({ configured: false, shared: true });
    api.createChannelIdentityMobileLink.mockResolvedValue({ qr_value: 'https://app.catsco.cc/mobile-link' });
    api.getGroupInfo.mockResolvedValue({ members: [], group: null });
    api.createArtifactContextSnapshot.mockResolvedValue({
      contract_version: 'catsco.artifact-context-ref.v1',
      context_ref: `acr_${'x'.repeat(43)}`,
      expires_at: '2026-08-14T12:05:00Z',
      revision: 1,
    });
    api.invalidateArtifactContextSnapshot.mockResolvedValue({ ok: true });
    api.sendArtifactAnnotations.mockResolvedValue({ seq_id: 100, metadata: {} });
    api.getCloudWorkers.mockResolvedValue({ workers: [] });
    api.getCloudArtifacts.mockResolvedValue({ artifacts: [], viewer_relation: 'owner' });
    api.listArtifactApps.mockResolvedValue({
      apps: [{
        id: 'saturday-demo',
        title: 'Saturday 演示应用',
        url: `${APP_ORIGIN}/saturday-demo/`,
        status: 'ready',
        updated_at: '2026-09-17T08:36:11.972Z',
      }],
    });
    api.revokeArtifactOpenBinding.mockResolvedValue({});
    api.requestArtifactLaunch.mockImplementation(async ({ topic_id }) => ({
      launch_url: `${APP_ORIGIN}/saturday-demo/`,
      open_binding: { contract_version: 'catsco.artifact-open-binding.v1',
        open_ref: `aob_${topic_id === 'p2p_1_3' ? 'B' : 'A'}`.padEnd(40, 'x'),
        topic_id, agent_uid: 7, app_id: 'saturday-demo', app_origin: APP_ORIGIN,
        expires_at: '2099-01-01T00:00:00Z' },
    }));
    api.getAgentFiles.mockResolvedValue({ files: [], has_more: false, next_before_id: 0 });
    api.getTopicFiles.mockResolvedValue({ files: [], has_more: false, next_before_id: 0 });
    api.uploadFile.mockResolvedValue({
      file_key: '20260610_default.jpg',
      url: '/uploads/images/20260610_default.jpg',
      name: 'default.jpg',
      size: 12,
      mime_type: 'image/jpeg',
    });
    api.getMobileUploadSession.mockResolvedValue({ session_id: 'abc123', files: [] });
    isMobileConversationShareBrowser.mockReturnValue(false);
    wsHandler = null;
    onWSMessage.mockImplementation((handler) => {
      wsHandler = handler;
      return vi.fn();
    });
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    vi.useRealTimers();
    vi.unstubAllGlobals();
    container.remove();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  async function openGatewayAppInSidebar(topic = 'p2p_1_2') {
    await mountTopic(root, topic, {
      composerDraftStore,
      cloudArtifactsRequest: {
        requestId: 'req-annotations',
        agentUid: 7,
        topicId: topic,
        initialTab: 'gateway',
      },
    });
    expect(container.querySelector('.cloud-artifacts-list')).not.toBeNull();
    await act(async () => {
      container.querySelector('.cloud-artifact-main').click();
      await Promise.resolve();
    });
    // Opening mints a launch code first, so the frame appears a tick later.
    await act(async () => {
      await flushPromises();
    });
    const frame = activeGatewayFrame(container);
    expect(frame).not.toBeNull();
    frame.dataset.legacyTopic = topic;
    return frame;
  }

  function sdkMessage(frame, data) {
    window.dispatchEvent(new MessageEvent('message', {
      data,
      origin: APP_ORIGIN,
      source: frame.contentWindow,
    }));
  }

  // Faithful SDK replay against the real host bridge. The connect handshake
  // posted by the host on frame load is captured (session_id + request_id);
  // ready echoes both, and the target arrives in the same session with the
  // capture page attached (matching B's four-gate target validation).
  async function followupReady(frame, page = { path: '/board' }) {
    const posted = [];
    const contentWindow = frame.contentWindow;
    const original = contentWindow.postMessage.bind(contentWindow);
    contentWindow.postMessage = (data, targetOrigin) => {
      posted.push(data);
      return original(data, targetOrigin);
    };
    await act(async () => {
      Simulate.load(frame);
      await Promise.resolve();
    });
    const connect = posted.filter((m) => m?.type === 'catsco.gateway.annotation.connect.v1').at(-1);
    expect(connect).toBeTruthy();
    await act(async () => {
      sdkMessage(frame, {
        type: 'catsco.gateway.annotation.ready.v1',
        contract_version: 'catsco.gateway-annotation-bridge.v1',
        session_id: connect.session_id,
        request_id: connect.request_id,
        capabilities: ['element', 'text', 'region'],
        screenshot_supported: true,
        page,
      });
      await Promise.resolve();
    });
    return connect;
  }

  // Test-only fixture migration: seed persisted comments with the current
  // parent mount capability, never drive the removed composer capture UI.
  // Actual production read/write/version/send/recovery functions run unchanged.
  async function followupCapture(frame, connect, page, id = 'a1', comment = '') {
    const drafts = await import('../utils/gateway-annotation-drafts');
    const topic = frame.dataset.legacyTopic || 'p2p_1_2';
    const openBinding = { contract_version: 'catsco.artifact-open-binding.v1',
      open_ref: `aob_${topic === 'p2p_1_3' ? 'B' : 'A'}`.padEnd(40, 'x'), topic_id: topic,
      agent_uid: 7, app_id: 'saturday-demo', app_origin: APP_ORIGIN, expires_at: '2099-01-01T00:00:00Z' };
    const current = drafts.readGatewayAnnotationDrafts(1, topic, 7, 'saturday-demo', undefined, legacyCapabilityOwner.current);
    const next = [...current, { id, kind: 'element', label: '', body: comment,
      target: { element_id: 'submit-btn', selector: 'button#submit-btn' }, page: { ...page }, open_binding: openBinding }];
    const persisted = drafts.writeGatewayAnnotationDrafts(1, topic, 7, 'saturday-demo', next,
      undefined, { capabilities: legacyCapabilityOwner.current });
    if (persisted) {
      const refreshed = await followupReady(frame, page);
      Object.assign(connect, refreshed);
    }
    return persisted;
  }

  async function sendMessageAndFlush() {
    const sendButton = [...container.querySelectorAll('button')]
      .find((button) => button.getAttribute('aria-label') === '发送');
    expect(sendButton).not.toBeNull();
    await act(async () => {
      sendButton.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    for (let round = 0; round < 3; round += 1) {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
    }
  }

  test('a failed send restores the annotation draft', async () => {
    api.sendArtifactAnnotations.mockRejectedValueOnce(new Error('网络故障'));
    const frame = await openGatewayAppInSidebar();
    const page = { path: '/board' };

    const connect = await followupReady(frame, page);
    await followupCapture(frame, connect, page, 'a1', '改成蓝色');

    const textarea = container.querySelector('.v3-composer textarea');
    await act(async () => {
      typeDraft(textarea, '请按标注调整');
    });
    await sendMessageAndFlush();

    expect(api.sendArtifactAnnotations).toHaveBeenCalledTimes(1);
    const bar = container.querySelector('.v3-gateway-annotation-bar');
    expect(bar?.textContent).toContain('改成蓝色');
    const textareaAfter = container.querySelector('.v3-composer textarea');
    expect(textareaAfter?.value).toBe('请按标注调整');
    const stored = sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1');
    expect(stored).toContain('a1');
  });

  test('switching topics hides the other conversation annotation drafts', async () => {
    const frame = await openGatewayAppInSidebar('p2p_1_2');
    const page = { path: '/board' };
    const connect = await followupReady(frame, page);
    await followupCapture(frame, connect, page, 'a1', '放在原会话');
    expect(container.querySelector('.v3-gateway-annotation-bar')?.textContent).toContain('放在原会话');

    await mountTopic(root, 'p2p_1_3');
    expect(container.querySelector('.v3-gateway-annotation-bar')).toBeNull();
    const textarea = container.querySelector('.v3-composer textarea');
    await act(async () => {
      typeDraft(textarea, '其他会话消息');
    });
    await sendMessageAndFlush();
    expect(api.sendMessage.mock.calls.at(-1)[1].metadata?.gateway_annotations).toBeUndefined();
  });

  test('restored old-page drafts block send after reopen ready', async () => {
    const bucket = 'p2p_1_2|7|saturday-demo';
    sessionStorage.setItem('catsco_gateway_annotation_drafts:v1:1', JSON.stringify({
      [bucket]: [{
        id: 'old-target',
        kind: 'element',
        body: 'old-comment',
        target: { element_id: 'old-node' },
        page: { path: '/old', revision: 'r1' },
      }],
      [`${bucket}.meta`]: { topic_id: 'p2p_1_2', agent_uid: 7, app_id: 'saturday-demo' },
    }));
    const frame = await openGatewayAppInSidebar();
    await followupReady(frame, { path: '/new', revision: 'r2' });
    await act(async () => {
      typeDraft(container.querySelector('.v3-composer textarea'), 'send-now');
    });
    await sendMessageAndFlush();
    expect(api.sendArtifactAnnotations).not.toHaveBeenCalled();
    expect(container.textContent).toMatch(/旧页面|页面已切换/);
  });

  test('drift then clear allows fresh capture on current page', async () => {
    const frame = await openGatewayAppInSidebar();
    const oldPage = { path: '/old', revision: 'r1' };
    const nextPage = { path: '/new', revision: 'r2' };
    const connect = await followupReady(frame, oldPage);
    await followupCapture(frame, connect, oldPage, 'fu1', 'review-comment');
    await act(async () => {
      sdkMessage(frame, {
        type: 'catsco.gateway.annotation.page.v1',
        contract_version: 'catsco.gateway-annotation-bridge.v1',
        session_id: connect.session_id,
        page: nextPage,
      });
      await Promise.resolve();
    });
    await act(async () => {
      container.querySelector('.v3-gateway-annotation-bar-clear').click();
      await Promise.resolve();
    });
    await followupCapture(frame, connect, nextPage, 'fu2', 'new-comment');
    await act(async () => {
      typeDraft(container.querySelector('.v3-composer textarea'), 'send-new');
    });
    await sendMessageAndFlush();
    expect(api.sendArtifactAnnotations.mock.calls.at(-1)[0].gateway_annotations.page).toEqual(nextPage);
    expect(api.sendArtifactAnnotations.mock.calls.at(-1)[0].gateway_annotations.annotations.map((a) => a.body)).toEqual(['new-comment']);
  });

  test('failed in-flight send preserves annotation despite newer ordinary text', async () => {
    let rejectSend;
    api.sendArtifactAnnotations.mockImplementationOnce(() => new Promise((_, reject) => { rejectSend = reject; }));
    const frame = await openGatewayAppInSidebar();
    const page = { path: '/board', revision: 'r1' };
    const connect = await followupReady(frame, page);
    await followupCapture(frame, connect, page, 'a1', 'review-comment');
    await act(async () => {
      typeDraft(container.querySelector('.v3-composer textarea'), 'original-send');
    });
    await sendMessageAndFlush();
    expect(rejectSend).toBeTypeOf('function');
    await act(async () => {
      typeDraft(container.querySelector('.v3-composer textarea'), 'newer-user-text');
    });
    await act(async () => {
      rejectSend(new Error('network'));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1')).toContain('review-comment');
    expect(container.querySelector('.v3-composer textarea').value).toBe('newer-user-text');
  });

  test('a failed send restores visible drafts and an immediate retry carries them', async () => {
    api.sendArtifactAnnotations.mockRejectedValueOnce(new Error('网络故障'));
    const frame = await openGatewayAppInSidebar();
    const page = { path: '/board' };
    const connect = await followupReady(frame, page);
    await followupCapture(frame, connect, page, 'a1', 'review-comment');

    const textarea = container.querySelector('.v3-composer textarea');
    await act(async () => {
      typeDraft(textarea, '第一次发送');
    });
    await sendMessageAndFlush();
    expect(api.sendArtifactAnnotations).toHaveBeenCalledTimes(1);

    // The restored draft is visible in the composer bar without reopening
    // the viewer, and the page certificate is intact.
    const bar = container.querySelector('.v3-gateway-annotation-bar');
    expect(bar?.textContent).toContain('review-comment');
    const storedBucket = JSON.parse(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1'));
    expect(storedBucket['p2p_1_2|7|saturday-demo'][0].page).toEqual(page);

    // Immediate retry: no viewer interaction, annotations ride along.
    await act(async () => {
      typeDraft(container.querySelector('.v3-composer textarea'), '重试正文');
    });
    await sendMessageAndFlush();
    expect(api.sendArtifactAnnotations).toHaveBeenCalledTimes(2);
    const retryPayload = api.sendArtifactAnnotations.mock.calls[1][0];
    expect(retryPayload.gateway_annotations.page).toEqual(page);
    expect(retryPayload.gateway_annotations.annotations.map((a) => a.body)).toEqual(['review-comment']);
    // Success clears the bucket.
    expect(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1')).toBeNull();
    expect(container.querySelector('.v3-gateway-annotation-bar')).toBeNull();
  });

  test('a failed send for a switched-away topic only restores that bucket storage', async () => {
    // Draft exists in topic p2p_1_2's bucket; the send hangs, the user moves
    // to p2p_1_3, and the request then fails. The original bucket is
    // restored in storage, but the active conversation's composer state is
    // not polluted with the other topic's annotations. (A second send while
    // the first is in flight is refused by the composer's in-flight guard,
    // so the pollution check is on state, not on a second API call.)
    let rejectSend;
    api.sendArtifactAnnotations.mockImplementationOnce(() => new Promise((_, reject) => { rejectSend = reject; }));
    const frame = await openGatewayAppInSidebar();
    const page = { path: '/board' };
    const connect = await followupReady(frame, page);
    await followupCapture(frame, connect, page, 'a1', 'review-comment');
    await act(async () => {
      typeDraft(container.querySelector('.v3-composer textarea'), '原会话正文');
    });
    await sendMessageAndFlush();
    expect(rejectSend).toBeTypeOf('function');

    // Switch topics while the request is still hanging.
    await mountTopic(root, 'p2p_1_3');
    expect(container.querySelector('.v3-gateway-annotation-bar')).toBeNull();

    await act(async () => {
      rejectSend(new Error('network'));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    // The original bucket is restored in storage only.
    const storedBucket = JSON.parse(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1'));
    expect(storedBucket['p2p_1_2|7|saturday-demo']?.[0]?.body).toBe('review-comment');
    // The active conversation's composer stays clean.
    expect(container.querySelector('.v3-gateway-annotation-bar')).toBeNull();
  });

  test('R2 logout cleanup cannot be undone by failed send after unmount', async () => {
    let rejectSend;
    api.sendArtifactAnnotations.mockImplementationOnce(() => new Promise((_, reject) => { rejectSend = reject; }));
    const frame = await openGatewayAppInSidebar();
    const page = { path: '/board', revision: 'r1' };
    const connect = await followupReady(frame, page);
    await followupCapture(frame, connect, page, 'r2old', 'old-login-comment');
    await act(async () => {
      typeDraft(container.querySelector('.v3-composer textarea'), 'first');
    });
    await sendMessageAndFlush();
    const { clearPersistedComposerDrafts } = await import('../utils/composer-draft-storage');
    await act(async () => {
      root.render(null);
      clearPersistedComposerDrafts();
    });
    expect(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1')).toBeNull();
    await act(async () => {
      rejectSend(new Error('late network failure'));
      await Promise.resolve();
      await Promise.resolve();
    });
    // The late failure callback belongs to the logged-out session: it must
    // not resurrect the cleaned bucket.
    expect(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1')).toBeNull();
  });

  test('R2F late success after logout cannot delete a same-account new-session draft', async () => {
    let resolveSend;
    api.sendArtifactAnnotations.mockImplementationOnce(() => new Promise((resolve) => { resolveSend = resolve; }));
    const frame = await openGatewayAppInSidebar();
    const page = { path: '/board', revision: 'r1' };
    const connect = await followupReady(frame, page);
    await followupCapture(frame, connect, page, 'old-login', 'old-comment');
    await act(async () => {
      typeDraft(container.querySelector('.v3-composer textarea'), 'first');
    });
    await sendMessageAndFlush();
    const drafts = await import('../utils/gateway-annotation-drafts');
    const { clearPersistedComposerDrafts } = await import('../utils/composer-draft-storage');
    await act(async () => {
      root.render(null);
      clearPersistedComposerDrafts();
    });
    // Simulate a same-account relogin writing a fresh bucket; the stale
    // success must not delete it.
    drafts.writeGatewayAnnotationDrafts(1, 'p2p_1_2', 7, 'saturday-demo', [{
      id: 'new-login',
      kind: 'element',
      body: 'new-login-comment',
      target: { element_id: 'btn' },
      page,
    }], undefined);
    await act(async () => {
      resolveSend({ seq_id: 123, metadata: {} });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1')).toContain('new-login-comment');
  });

  test('R2 failure merge must not stamp new-page annotation with snapshot old page', async () => {
    let rejectSend;
    api.sendArtifactAnnotations.mockImplementationOnce(() => new Promise((_, reject) => { rejectSend = reject; }));
    const frame = await openGatewayAppInSidebar();
    const oldPage = { path: '/old', revision: 'r1' };
    const nextPage = { path: '/new', revision: 'r2' };
    const connect = await followupReady(frame, oldPage);
    await followupCapture(frame, connect, oldPage, 'old', 'old-comment');
    await act(async () => {
      typeDraft(container.querySelector('.v3-composer textarea'), 'first');
    });
    await sendMessageAndFlush();
    // Navigate to a new document while the send is pending (no drafts left
    // after the pre-clear, so the UI follows the new page), capture there.
    await act(async () => {
      sdkMessage(frame, {
        type: 'catsco.gateway.annotation.page.v1',
        contract_version: 'catsco.gateway-annotation-bridge.v1',
        session_id: connect.session_id,
        page: nextPage,
      });
      await Promise.resolve();
    });
    await followupCapture(frame, connect, nextPage, 'new', 'new-comment');
    await act(async () => {
      rejectSend(new Error('network'));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    // Both comments survive the merge, but the bucket must never send with a
    // single stamped page: a retry is blocked until the user cleans up.
    expect(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1')).toContain('old-comment');
    expect(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1')).toContain('new-comment');
    await act(async () => {
      typeDraft(container.querySelector('.v3-composer textarea'), 'retry');
    });
    await sendMessageAndFlush();
    const sent = api.sendArtifactAnnotations.mock.calls.at(-1)[0]?.gateway_annotations;
    expect(sent?.annotations?.some((a) => a.body === 'new-comment') && sent?.page?.path === '/old').toBe(false);
  });

  test('R2 legacy rows without capture page cannot inherit reopened document page', async () => {
    const bucket = 'p2p_1_2|7|saturday-demo';
    sessionStorage.setItem('catsco_gateway_annotation_drafts:v1:1', JSON.stringify({
      [bucket]: [{ id: 'legacy', kind: 'element', body: 'legacy-comment', target: { element_id: 'old' } }],
      [`${bucket}.meta`]: { topic_id: 'p2p_1_2', agent_uid: 7, app_id: 'saturday-demo' },
    }));
    const frame = await openGatewayAppInSidebar();
    await followupReady(frame, { path: '/new', revision: 'r2' });
    await act(async () => {
      typeDraft(container.querySelector('.v3-composer textarea'), 'send');
    });
    await sendMessageAndFlush();
    // Legacy rows have no capture page: they cannot inherit the reopened
    // document's page, so the send is refused.
    expect(api.sendArtifactAnnotations).not.toHaveBeenCalled();
  });

  test('R2 over-limit comments must not delete previously persisted draft silently', async () => {
    const frame = await openGatewayAppInSidebar();
    const page = { path: '/board', revision: 'r1' };
    const connect = await followupReady(frame, page);
    await followupCapture(frame, connect, page, 'short', 'keep-me');
    for (let i = 0; i < 3; i += 1) {
      await followupCapture(frame, connect, page, `heavy${i}`, '批'.repeat(1900));
    }
    const stored = sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1');
    expect(stored).toContain('keep-me');
  });

  test('R2 success consumes snapshot only and retains pending new annotations', async () => {
    let resolveSend;
    api.sendArtifactAnnotations.mockImplementationOnce(() => new Promise((resolve) => { resolveSend = resolve; }));
    const frame = await openGatewayAppInSidebar();
    const page = { path: '/board', revision: 'r1' };
    const connect = await followupReady(frame, page);
    await followupCapture(frame, connect, page, 'sent', 'sent-comment');
    await act(async () => {
      typeDraft(container.querySelector('.v3-composer textarea'), 'first');
    });
    await sendMessageAndFlush();
    // While the request is pending, capture another annotation.
    await followupCapture(frame, connect, page, 'pending', 'pending-comment');
    await act(async () => {
      resolveSend({ seq_id: 123, metadata: {} });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    const stored = JSON.parse(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1'));
    expect(stored['p2p_1_2|7|saturday-demo'].map((a) => a.body)).toEqual(['pending-comment']);
  });

  test('R2 old send preparation cannot snapshot annotations from newly active topic', async () => {
    const frame = await openGatewayAppInSidebar('p2p_1_2');
    const page = { path: '/board', revision: 'r1' };
    const connect = await followupReady(frame, page);
    await followupCapture(frame, connect, page, 'topic1', 'topic1-comment');
    await act(async () => {
      typeDraft(container.querySelector('.v3-composer textarea'), 'topic1-body');
    });
    const resolvePoll = await deferPhoneUploadPoll(composerDraftStore);
    // Send topic A: the send's phone-upload poll is parked unresolved.
    await act(async () => {
      const sendButton = [...container.querySelectorAll('button')]
        .find((button) => button.getAttribute('aria-label') === '发送');
      sendButton?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    // Switch to topic B, open the same app, capture there.
    const frame2 = await openGatewayAppInSidebar('p2p_1_3');
    const connect2 = await followupReady(frame2, page);
    await followupCapture(frame2, connect2, page, 'topic2', 'topic2-comment');
    // Now the topic-A poll resolves; the queued A send must only carry A's
    // annotations, never B's.
    await act(async () => {
      resolvePoll({ session_id: 'abc123', files: [] });
      await Promise.resolve();
      await Promise.resolve();
    });
    // Topic switch closes/revokes A before submission: fail closed rather
    // than leaking the prepared A payload into B or ordinary-message routing.
    expect(api.sendArtifactAnnotations).not.toHaveBeenCalled();
    expect(api.sendMessage).not.toHaveBeenCalled();
    expect(container.querySelector('.v3-gateway-annotation-bar')?.textContent).toContain('topic2-comment');
    await act(async () => {
      typeDraft(container.querySelector('.v3-composer textarea'), 'topic2-body');
    });
    await sendMessageAndFlush();
    const nextCall = api.sendArtifactAnnotations.mock.calls.at(-1);
    expect(nextCall[0].open_ref).toBe('aob_B'.padEnd(40, 'x'));
    expect(nextCall[0]?.gateway_annotations?.annotations?.some((a) => a.body === 'topic2-comment')).toBe(true);
  });

  test('R2 success after skipped preclear retains annotations added while request pending', async () => {
    let resolveSend;
    api.sendArtifactAnnotations.mockImplementationOnce(() => new Promise((resolve) => { resolveSend = resolve; }));
    const frame = await openGatewayAppInSidebar();
    const page = { path: '/board', revision: 'r1' };
    const connect = await followupReady(frame, page);
    await followupCapture(frame, connect, page, 'snapshot', 'snapshot-comment');
    await act(async () => {
      typeDraft(container.querySelector('.v3-composer textarea'), 'old-body');
    });
    const resolvePoll = await deferPhoneUploadPoll(composerDraftStore);
    await sendMessageAndFlush();
    await act(async () => {
      typeDraft(container.querySelector('.v3-composer textarea'), 'new-body-before-clear');
    });
    await act(async () => {
      resolvePoll({ session_id: 'abc123', files: [] });
      await Promise.resolve();
      await Promise.resolve();
    });
    await vi.waitFor(() => expect(resolveSend).toBeTypeOf('function'));
    await followupCapture(frame, connect, page, 'pending', 'pending-comment');
    await act(async () => {
      resolveSend({ seq_id: 123, metadata: {} });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    const stored = JSON.parse(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1'));
    expect(stored?.['p2p_1_2|7|saturday-demo']?.map((a) => a.body)).toEqual(['pending-comment']);
    expect(container.querySelector('.v3-gateway-annotation-bar')?.textContent).toContain('pending-comment');
  });

  test('R2 success may not wipe pending annotations if ordinary draft returned to snapshot body', async () => {
    let resolveSend;
    api.sendArtifactAnnotations.mockImplementationOnce(() => new Promise((resolve) => { resolveSend = resolve; }));
    const frame = await openGatewayAppInSidebar();
    const page = { path: '/board', revision: 'r1' };
    const connect = await followupReady(frame, page);
    await followupCapture(frame, connect, page, 'snapshot', 'snapshot-comment');
    await act(async () => {
      typeDraft(container.querySelector('.v3-composer textarea'), 'original-body');
    });
    const resolvePoll = await deferPhoneUploadPoll(composerDraftStore);
    await sendMessageAndFlush();
    await act(async () => {
      typeDraft(container.querySelector('.v3-composer textarea'), 'new-body');
    });
    await act(async () => {
      resolvePoll({ session_id: 'abc123', files: [] });
      await Promise.resolve();
      await Promise.resolve();
    });
    await vi.waitFor(() => expect(resolveSend).toBeTypeOf('function'));
    await followupCapture(frame, connect, page, 'pending', 'pending-comment');
    // Returning the body to the snapshot text changes the mutation revision
    // again; the ordinary clear must not consume the pending annotation.
    await act(async () => {
      typeDraft(container.querySelector('.v3-composer textarea'), 'original-body');
    });
    await act(async () => {
      resolveSend({ seq_id: 123, metadata: {} });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    const stored = JSON.parse(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1'));
    expect(stored?.['p2p_1_2|7|saturday-demo']?.map((a) => a.body)).toEqual(['pending-comment']);
  });

  test('R3 new same-bucket capture during preparation survives successful snapshot send', async () => {
    const frame = await openGatewayAppInSidebar();
    const page = {path:'/board', revision:'r1'};
    const connect = await followupReady(frame,page);
    await followupCapture(frame,connect,page,'sent','original-comment');
    await act(async()=>typeDraft(container.querySelector('.v3-composer textarea'),'original-body'));
    const resolvePoll = await deferPhoneUploadPoll(composerDraftStore);
    await sendMessageAndFlush();
    await followupCapture(frame,connect,page,'new-preparation','new-preparation-comment');
    await act(async()=>{resolvePoll({session_id:'abc123',files:[]});await Promise.resolve();});
    await vi.waitFor(()=>expect(api.sendArtifactAnnotations).toHaveBeenCalledTimes(1));
    expect(api.sendArtifactAnnotations.mock.calls[0][0].gateway_annotations.annotations.map(a=>a.body)).toEqual(['original-comment']);
    expect(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1')||'').toContain('new-preparation-comment');
  });

  test('R3 failed clear keeps saved rows visible when removeItem refuses', async()=>{
    const frame=await openGatewayAppInSidebar();const page={path:'/board',revision:'r1'};
    const connect=await followupReady(frame,page);
    await followupCapture(frame,connect,page,'saved','saved-comment');
    expect(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1')).toContain('saved-comment');
    const spy=vi.spyOn(sessionStorage,'removeItem').mockImplementation(()=>{throw new Error('blocked remove');});
    await act(async()=>container.querySelector('.v3-gateway-annotation-bar-clear').click());
    expect(container.querySelector('.v3-gateway-annotation-bar')?.textContent||'').toContain('saved-comment');
    spy.mockRestore();
  });

  test('R3 failure restore persists all legal snapshot and pending rows or reports refusal', async()=>{
    let rejectSend;
    api.sendArtifactAnnotations.mockImplementationOnce(()=>new Promise((_,reject)=>{rejectSend=reject;}));
    const frame=await openGatewayAppInSidebar();const page={path:'/board',revision:'r1'};
    const connect=await followupReady(frame,page);
    await followupCapture(frame,connect,page,'old-heavy','旧'.repeat(1900));
    await followupCapture(frame,connect,page,'old-heavy2','原'.repeat(1900));
    await act(async()=>typeDraft(container.querySelector('.v3-composer textarea'),'send'));
    await sendMessageAndFlush();
    expect(rejectSend).toBeTypeOf('function');
    expect(api.sendArtifactAnnotations.mock.calls[0][0].gateway_annotations.annotations.map(a=>a.id)).toEqual(['old-heavy','old-heavy2']);
    await followupCapture(frame,connect,page,'pending-heavy','新'.repeat(1900));
    await followupCapture(frame,connect,page,'pending-heavy2','后'.repeat(1900));
    expect(JSON.parse(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1'))['p2p_1_2|7|saturday-demo'].map(a=>a.id)).toEqual(['pending-heavy','pending-heavy2']);
    await act(async()=>{rejectSend(new Error('network'));await Promise.resolve();});
    const persisted=JSON.parse(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1'));
    expect(persisted?.['p2p_1_2|7|saturday-demo']?.map(a=>a.id)).toContain('old-heavy');
  });
  test('R3 removal refusal in a multi-bucket map keeps rows visible', async()=>{
    const frame=await openGatewayAppInSidebar();const page={path:'/board',revision:'r1'};
    const connect=await followupReady(frame,page);
    await followupCapture(frame,connect,page,'saved','saved-comment');
    const util=await import('../utils/gateway-annotation-drafts');
    util.writeGatewayAnnotationDrafts(1,'p2p_1_3',7,'saturday-demo',[{id:'other',kind:'element',body:'other-comment',target:{element_id:'other'},page}]);
    const before=sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1');
    vi.spyOn(sessionStorage,'setItem').mockImplementation(()=>{throw new Error('quota denied');});
    await act(async()=>container.querySelector('.v3-gateway-annotation-bar-clear').click());
    expect(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1')).toBe(before);
    expect(container.querySelector('.v3-gateway-annotation-bar')?.textContent||'').toContain('saved-comment');
  });

  test('R3 failed snapshot does not overwrite newer same-ID saved edit', async()=>{
    let rejectSend;
    api.sendArtifactAnnotations.mockImplementationOnce(()=>new Promise((_,reject)=>{rejectSend=reject;}));
    const frame=await openGatewayAppInSidebar();const page={path:'/board',revision:'r1'};
    const connect=await followupReady(frame,page);
    await followupCapture(frame,connect,page,'same','original-comment');
    await act(async()=>typeDraft(container.querySelector('.v3-composer textarea'),'send'));
    await sendMessageAndFlush();
    // An SDK can re-emit a stable id; once preclear has removed it, a fresh
    // capture with that same id is allowed by the UI and receives newer body.
    await followupCapture(frame,connect,page,'same','newer-comment');
    expect(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1')).toContain('newer-comment');
    await act(async()=>{rejectSend(new Error('network'));await Promise.resolve();});
    expect(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1')).toContain('newer-comment');
  });

  test('R3 existing row edited during skipped preparation survives success',async()=>{
    let resolveSend;
    api.sendArtifactAnnotations.mockImplementationOnce(()=>new Promise(resolve=>{resolveSend=resolve;}));
    const frame=await openGatewayAppInSidebar();const page={path:'/board',revision:'r1'};
    const connect=await followupReady(frame,page);
    await followupCapture(frame,connect,page,'edit','original-comment');
    await act(async()=>typeDraft(container.querySelector('.v3-composer textarea'),'old-body'));
    await act(async()=>container.querySelector('.v3-gateway-annotation-bar-body').click());
    const resolvePoll = await deferPhoneUploadPoll(composerDraftStore);
    await sendMessageAndFlush();
    await act(async()=>typeDraft(container.querySelector('.v3-composer textarea'),'new-body'));
    await act(async()=>{resolvePoll({session_id:'abc123',files:[]});await Promise.resolve();});
    await vi.waitFor(()=>expect(resolveSend).toBeTypeOf('function'));
    const editor=container.querySelector('.v3-gateway-annotation-bar-edit');
    expect(editor).not.toBeNull();expect(editor.disabled).toBe(false);
    await act(async()=>typeDraft(editor,'edited-pending-comment'));
    await act(async()=>Simulate.keyDown(editor,{key:'Enter'}));
    expect(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1')).toContain('edited-pending-comment');
    expect(api.sendArtifactAnnotations.mock.calls[0][0].gateway_annotations.annotations[0].body).toBe('original-comment');
    await act(async()=>{resolveSend({seq_id:124,metadata:{}});await Promise.resolve();});
    expect(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1')||'').toContain('edited-pending-comment');
  });

  test('R3 refused recovery retains failed and pending comments visibly', async () => {
    let rejectSend;
    api.sendArtifactAnnotations.mockImplementationOnce(() => new Promise((_, reject) => { rejectSend = reject; }));
    const frame = await openGatewayAppInSidebar();
    const page = { path: '/board', revision: 'r1' };
    const connect = await followupReady(frame, page);
    await followupCapture(frame, connect, page, 'old-quota', 'original-comment');
    await act(async () => typeDraft(container.querySelector('.v3-composer textarea'), 'send'));
    await sendMessageAndFlush();
    await followupCapture(frame, connect, page, 'new-quota', 'pending-comment');
    const refused = vi.spyOn(sessionStorage, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    await act(async () => { rejectSend(new Error('network')); await Promise.resolve(); });
    expect(container.querySelector('.v3-gateway-annotation-bar')?.textContent).toContain('original-comment');
    expect(container.querySelector('.v3-gateway-annotation-bar')?.textContent).toContain('pending-comment');
    expect(container.querySelector('.v3-gateway-annotation-notice')?.textContent).toMatch(/无法保存|备份/);
    refused.mockRestore();
  });

  test('R3 auth changed during preparation blocks old annotation request',async()=>{
    const auth=await import('../auth-session');auth.setToken('r3-old-session');
    const frame=await openGatewayAppInSidebar();const page={path:'/board',revision:'r1'};
    const connect=await followupReady(frame,page);await followupCapture(frame,connect,page,'auth','old-session-comment');
    await act(async()=>typeDraft(container.querySelector('.v3-composer textarea'),'send'));
    const resolvePoll = await deferPhoneUploadPoll(composerDraftStore);
    await sendMessageAndFlush();
    await act(async()=>{auth.setToken(null);auth.setToken('r3-new-session');resolvePoll({session_id:'abc123',files:[]});await Promise.resolve();});
    await vi.waitFor(()=>expect(container.querySelector('.v3-composer-box')?.getAttribute('aria-busy')).toBe('false'));
    expect(api.sendArtifactAnnotations).not.toHaveBeenCalled();
    auth.setToken(null);
  });

  test('R3 short failure merge retains both different-ID comments',async()=>{
    let rejectSend;api.sendArtifactAnnotations.mockImplementationOnce(()=>new Promise((_,reject)=>{rejectSend=reject;}));
    const frame=await openGatewayAppInSidebar();const page={path:'/board',revision:'r1'};const connect=await followupReady(frame,page);
    await followupCapture(frame,connect,page,'old','old-comment');await act(async()=>typeDraft(container.querySelector('.v3-composer textarea'),'send'));await sendMessageAndFlush();
    await followupCapture(frame,connect,page,'new','new-comment');await act(async()=>{rejectSend(new Error('network'));await Promise.resolve();});
    const rows=JSON.parse(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1'))['p2p_1_2|7|saturday-demo'];
    expect(rows.map(a=>a.body)).toEqual(['old-comment','new-comment']);
  });

  async function reviewerQuotaRecovery() {
    let rejectSend;
    api.sendArtifactAnnotations.mockImplementationOnce(() => new Promise((_, reject) => { rejectSend = reject; }));
    const page = {path:'/board', revision:'r1'};
    const frame = await openGatewayAppInSidebar();
    const connect = await followupReady(frame, page);
    await followupCapture(frame, connect, page, 'recovery-old', 'old-recovery-comment');
    await act(async () => typeDraft(container.querySelector('.v3-composer textarea'), 'send'));
    await sendMessageAndFlush();
    expect(rejectSend).toBeTypeOf('function');
    await followupCapture(frame, connect, page, 'recovery-pending', 'pending-recovery-comment');
    const refuse = vi.spyOn(sessionStorage, 'setItem').mockImplementation(() => {throw new Error('local quota refusal');});
    await act(async () => {rejectSend(new Error('network')); await flushPromises();});
    expect(container.querySelectorAll('.v3-gateway-annotation-bar-item')).toHaveLength(2);
    expect(container.textContent).toContain('old-recovery-comment');
    expect(container.textContent).toContain('pending-recovery-comment');
    expect(container.querySelector('.v3-gateway-annotation-notice').textContent).toMatch(/备份/);
    refuse.mockRestore();
    return {frame,connect,page};
  }

  test('Reviewer recovery retry success must stay consumed when bucket reactivates', async () => {
    await reviewerQuotaRecovery();
    await act(async () => typeDraft(container.querySelector('.v3-composer textarea'), 'retry'));
    await sendMessageAndFlush();
    expect(api.sendArtifactAnnotations).toHaveBeenCalledTimes(2);
    expect(api.sendArtifactAnnotations.mock.calls[1][0].gateway_annotations.annotations.map(a => a.id)).toEqual(['recovery-old','recovery-pending']);
    expect(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1')).toBeNull();
    expect(container.querySelector('.v3-gateway-annotation-bar')).toBeNull();
    await mountTopic(root, 'p2p_1_3');
    const frame = await openGatewayAppInSidebar('p2p_1_2');
    await followupReady(frame, {path:'/board',revision:'r1'});
    expect(container.querySelector('.v3-gateway-annotation-bar')).toBeNull();
  });

  test('Reviewer successful recovery edit and capture must supersede stale recovery rows', async () => {
    const {frame,connect,page} = await reviewerQuotaRecovery();
    await act(async () => container.querySelector('.v3-gateway-annotation-bar-body').click());
    await act(async () => typeDraft(container.querySelector('.v3-gateway-annotation-bar-edit'), 'edited-recovery-comment'));
    await act(async () => Simulate.keyDown(container.querySelector('.v3-gateway-annotation-bar-edit'), {key:'Enter'}));
    expect(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1')).toContain('edited-recovery-comment');
    expect(container.querySelector('.v3-gateway-annotation-bar').textContent).toContain('edited-recovery-comment');
    await followupCapture(frame,connect,page,'recovery-fresh','fresh-recovery-comment');
    expect(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1')).toContain('fresh-recovery-comment');
    expect(container.querySelector('.v3-gateway-annotation-bar').textContent).toContain('edited-recovery-comment');
    expect(container.querySelector('.v3-gateway-annotation-bar').textContent).toContain('fresh-recovery-comment');
  });

  test('Reviewer same-content delete recreate during preparation keeps newer version', async () => {
    const frame=await openGatewayAppInSidebar(); const page={path:'/board',revision:'r1'};
    const connect=await followupReady(frame,page);
    await followupCapture(frame,connect,page,'aba','same-comment');
    const read=() => JSON.parse(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1'))['p2p_1_2|7|saturday-demo'];
    const oldRevision=read()[0].draft_revision;
    await act(async()=>typeDraft(container.querySelector('.v3-composer textarea'),'send'));
    const resolvePoll = await deferPhoneUploadPoll(composerDraftStore);
    await sendMessageAndFlush();
    await act(async()=>container.querySelector('.v3-gateway-annotation-bar-clear').click());
    await followupCapture(frame,connect,page,'aba','same-comment');
    const newer=read()[0].draft_revision;expect(newer).toBeGreaterThan(oldRevision);
    await act(async()=>{resolvePoll({session_id:'abc123',files:[]});await flushPromises();});
    await vi.waitFor(()=>expect(api.sendArtifactAnnotations).toHaveBeenCalledTimes(1));
    expect(read()[0].draft_revision).toBe(newer);
    expect(container.querySelector('.v3-gateway-annotation-bar').textContent).toContain('same-comment');
  });

  test('Reviewer legacy page-certified same-content recreate during preparation protects ABA', async () => {
    const bucket='p2p_1_2|7|saturday-demo'; const page={path:'/board',revision:'r1'};
    sessionStorage.setItem('catsco_gateway_annotation_drafts:v1:1',JSON.stringify({[bucket]:[{id:'legacy-aba',kind:'element',body:'same-comment',target:{element_id:'submit-btn',selector:'button#submit-btn'},page}],[`${bucket}.meta`]:{topic_id:'p2p_1_2',agent_uid:7,app_id:'saturday-demo'}}));
    const frame=await openGatewayAppInSidebar();const connect=await followupReady(frame,page);
    await act(async()=>typeDraft(container.querySelector('.v3-composer textarea'),'send'));
    const resolvePoll = await deferPhoneUploadPoll(composerDraftStore);
    await sendMessageAndFlush();
    await act(async()=>container.querySelector('.v3-gateway-annotation-bar-clear').click());
    await followupCapture(frame,connect,page,'legacy-aba','same-comment');
    const before=sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1');expect(before).toContain('draft_revision');
    await act(async()=>{resolvePoll({session_id:'abc123',files:[]});await flushPromises();});
    // A legacy page certificate is not an open certificate. Recreating the
    // same content cannot grant the old frozen snapshot the new capability.
    expect(api.sendArtifactAnnotations).not.toHaveBeenCalled();
    expect(api.sendMessage).not.toHaveBeenCalled();
    expect(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1')||'').toContain('same-comment');
  });

  test('Reviewer recovery scope stays isolated after auth session changes on same mount', async () => {
    await reviewerQuotaRecovery();
    const auth=await import('../auth-session');
    await act(async()=>{auth.setToken('reviewer-new-login'); sessionStorage.removeItem('catsco_gateway_annotation_drafts:v1:1');});
    await mountTopic(root,'p2p_1_3');
    const frame=await openGatewayAppInSidebar('p2p_1_2');await followupReady(frame,{path:'/board',revision:'r1'});
    expect(container.querySelector('.v3-gateway-annotation-bar')).toBeNull();
    auth.setToken(null);
  });




  test('R4 recovery storage success after failed send must refresh the row version consumed by next send', async()=>{
    let rejectSend;
    api.sendArtifactAnnotations.mockImplementationOnce(()=>new Promise((_,reject)=>{rejectSend=reject;}));
    const frame=await openGatewayAppInSidebar(); const page={path:'/board',revision:'r1'}; const connect=await followupReady(frame,page);
    await followupCapture(frame,connect,page,'stable','original');
    const read=()=>JSON.parse(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1')||'{}')['p2p_1_2|7|saturday-demo']||[];
    const firstVersion=read()[0].draft_revision;
    await act(async()=>typeDraft(container.querySelector('.v3-composer textarea'),'first')); await sendMessageAndFlush();
    await act(async()=>{rejectSend(new Error('network'));await flushPromises();});
    expect(read()[0].draft_revision).toBeGreaterThan(firstVersion);
    expect(container.querySelector('.v3-gateway-annotation-bar').textContent).toContain('original');
    await act(async()=>typeDraft(container.querySelector('.v3-composer textarea'),'retry'));await sendMessageAndFlush();
    expect(api.sendArtifactAnnotations).toHaveBeenCalledTimes(2);expect(read()).toHaveLength(0);
  });

  test('R4 quota recovery retry failure must not replace memory newer same-ID comment with older persisted version',async()=>{
    let rejectFirst,rejectRetry;
    api.sendArtifactAnnotations.mockImplementationOnce(()=>new Promise((_,r)=>{rejectFirst=r;}));
    const frame=await openGatewayAppInSidebar();const page={path:'/board',revision:'r1'};const connect=await followupReady(frame,page);
    await followupCapture(frame,connect,page,'old','old-comment');
    await act(async()=>typeDraft(container.querySelector('.v3-composer textarea'),'first'));await sendMessageAndFlush();
    await followupCapture(frame,connect,page,'pending','pending-comment');
    const refuseSet=vi.spyOn(sessionStorage,'setItem').mockImplementation(()=>{throw new Error('quota');});
    await act(async()=>{rejectFirst(new Error('network'));await flushPromises();});
    expect(container.querySelectorAll('.v3-gateway-annotation-bar-item')).toHaveLength(2);
    // A retry preclear is also refused; the complete recovery remains authoritative.
    api.sendArtifactAnnotations.mockImplementationOnce(()=>new Promise((_,r)=>{rejectRetry=r;}));
    const refuseRemove=vi.spyOn(sessionStorage,'removeItem').mockImplementation(()=>{throw new Error('blocked');});
    await act(async()=>typeDraft(container.querySelector('.v3-composer textarea'),'retry'));await sendMessageAndFlush();
    expect(rejectRetry).toBeTypeOf('function');
    expect(api.sendArtifactAnnotations.mock.calls[1][0].gateway_annotations.annotations.map(a=>a.id)).toEqual(['old','pending']);
    await act(async()=>{rejectRetry(new Error('network'));await flushPromises();});
    expect(container.querySelectorAll('.v3-gateway-annotation-bar-item')).toHaveLength(2);
    expect(container.querySelector('.v3-gateway-annotation-bar').textContent).toContain('old-comment');
    refuseSet.mockRestore();refuseRemove.mockRestore();
  });

  test('R4 repeated retry with refused preclear and later successful cleanup preserves unseen same-ID edit',async()=>{
    let resolveSend;
    const {frame,connect,page}=await reviewerQuotaRecovery();
    await act(async()=>container.querySelector('.v3-gateway-annotation-bar-body').click());
    await act(async()=>typeDraft(container.querySelector('.v3-composer textarea'),'retry'));
    const resolvePoll = await deferPhoneUploadPoll(composerDraftStore);
    api.sendArtifactAnnotations.mockImplementationOnce(()=>new Promise(r=>{resolveSend=r;}));await sendMessageAndFlush();
    await act(async()=>typeDraft(container.querySelector('.v3-gateway-annotation-bar-edit'),'new-preparation-edit'));
    await act(async()=>Simulate.keyDown(container.querySelector('.v3-gateway-annotation-bar-edit'),{key:'Enter'}));
    await act(async()=>{resolvePoll({session_id:'abc123',files:[]});await flushPromises();});
    await vi.waitFor(()=>expect(resolveSend).toBeTypeOf('function'));
    await act(async()=>{resolveSend({seq_id:130,metadata:{}});await flushPromises();});
    expect(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1')).toContain('new-preparation-edit');
  });

  test('R4 recovering over-size comments can be shortened one at a time without deleting other comments',async()=>{
    let rejectSend;
    api.sendArtifactAnnotations.mockImplementationOnce(()=>new Promise((_,r)=>{rejectSend=r;}));
    const frame=await openGatewayAppInSidebar();const page={path:'/board',revision:'r1'};const connect=await followupReady(frame,page);
    await followupCapture(frame,connect,page,'old-a','旧'.repeat(1900));await followupCapture(frame,connect,page,'old-b','原'.repeat(1900));
    await act(async()=>typeDraft(container.querySelector('.v3-composer textarea'),'send'));await sendMessageAndFlush();
    await followupCapture(frame,connect,page,'pending-a','新'.repeat(1900));await followupCapture(frame,connect,page,'pending-b','后'.repeat(1900));
    await act(async()=>{rejectSend(new Error('network'));await flushPromises();});
    expect(container.querySelectorAll('.v3-gateway-annotation-bar-item')).toHaveLength(4);
    await act(async()=>container.querySelector('.v3-gateway-annotation-bar-body').click());
    await act(async()=>typeDraft(container.querySelector('.v3-gateway-annotation-bar-edit'),'short'));
    await act(async()=>Simulate.keyDown(container.querySelector('.v3-gateway-annotation-bar-edit'),{key:'Enter'}));
    const saved=JSON.parse(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1'))['p2p_1_2|7|saturday-demo'];
    expect(saved).toHaveLength(4);expect(saved[0].body).toBe('short');
  });

  test('R4 late success in original app cannot overwrite newly active app visible drafts',async()=>{
    let resolveSend;api.sendArtifactAnnotations.mockImplementationOnce(()=>new Promise(r=>{resolveSend=r;}));
    const frame=await openGatewayAppInSidebar();const page={path:'/board',revision:'r1'};const connect=await followupReady(frame,page);
    await followupCapture(frame,connect,page,'old','original-app');
    await act(async()=>typeDraft(container.querySelector('.v3-composer textarea'),'send'));await sendMessageAndFlush();
    await mountTopic(root,'p2p_1_3');const next=await openGatewayAppInSidebar('p2p_1_3');const c=await followupReady(next,page);
    await followupCapture(next,c,page,'new','other-topic-comment');
    await act(async()=>{resolveSend({seq_id:135,metadata:{}});await flushPromises();});
    expect(container.querySelector('.v3-gateway-annotation-bar').textContent).toContain('other-topic-comment');
    expect(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1')).toContain('other-topic-comment');
  });


  test('R4 shortening multiple recovered comments must save intermediate bounded recovery set',async()=>{
    let rejectSend;api.sendArtifactAnnotations.mockImplementationOnce(()=>new Promise((_,r)=>{rejectSend=r;}));
    const frame=await openGatewayAppInSidebar();const page={path:'/board',revision:'r1'};const connect=await followupReady(frame,page);
    for(const id of ['old-a','old-b'])await followupCapture(frame,connect,page,id,'批'.repeat(1900));
    await act(async()=>typeDraft(container.querySelector('.v3-composer textarea'),'send'));await sendMessageAndFlush();
    for(const id of ['new-a','new-b'])await followupCapture(frame,connect,page,id,'新'.repeat(1900));
    await act(async()=>{rejectSend(new Error('network'));await flushPromises();});
    expect(container.querySelectorAll('.v3-gateway-annotation-bar-item')).toHaveLength(4);
    for(let i=0;i<2;i++){
      await act(async()=>container.querySelectorAll('.v3-gateway-annotation-bar-body')[i]?.click());
      const editor=container.querySelector('.v3-gateway-annotation-bar-edit');expect(editor).not.toBeNull();
      await act(async()=>typeDraft(editor,'short-'+i));await act(async()=>Simulate.keyDown(editor,{key:'Enter'}));
      expect(container.querySelector('.v3-gateway-annotation-bar-edit')).toBeNull();
    }
    const rows=JSON.parse(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1'))['p2p_1_2|7|saturday-demo'];expect(rows).toHaveLength(4);expect(rows[0].body).toBe('short-0');expect(rows[1].body).toBe('short-1');
  });

  test('R4 prepared snapshot new page guard must not read drift from newly active other topic',async()=>{
    const frame=await openGatewayAppInSidebar();const page={path:'/board',revision:'r1'};const c=await followupReady(frame,page);
    await followupCapture(frame,c,page,'topic-a','old-topic');await act(async()=>typeDraft(container.querySelector('.v3-composer textarea'),'body-a'));
    const resolvePoll = await deferPhoneUploadPoll(composerDraftStore);
    await sendMessageAndFlush();
    await mountTopic(root,'p2p_1_3');const next=await openGatewayAppInSidebar('p2p_1_3');const c2=await followupReady(next,page);await followupCapture(next,c2,page,'topic-b','other-topic');
    await act(async()=>{sdkMessage(next,{type:'catsco.gateway.annotation.page.v1',contract_version:'catsco.gateway-annotation-bridge.v1',session_id:c2.session_id,page:{path:'/new',revision:'r2'}});await flushPromises();});
    await act(async()=>{resolvePoll({session_id:'abc123',files:[]});await flushPromises();});
    expect(api.sendArtifactAnnotations).not.toHaveBeenCalled();expect(api.sendMessage).not.toHaveBeenCalled();
  });



  test('R5 navigation after preclear and failure restore must reject retry of old document',async()=>{
    let rejectSend;api.sendArtifactAnnotations.mockImplementationOnce(()=>new Promise((_,r)=>{rejectSend=r;}));
    const frame=await openGatewayAppInSidebar();const page={path:'/board',revision:'r1'};const c=await followupReady(frame,page);
    await followupCapture(frame,c,page,'old','old-page-comment');await act(async()=>typeDraft(container.querySelector('.v3-composer textarea'),'first'));await sendMessageAndFlush();expect(rejectSend).toBeTypeOf('function');
    await act(async()=>{sdkMessage(frame,{type:'catsco.gateway.annotation.page.v1',contract_version:'catsco.gateway-annotation-bridge.v1',session_id:c.session_id,page:{path:'/new',revision:'r2'}});await flushPromises();});
    await act(async()=>{rejectSend(new Error('network'));await flushPromises();});
    expect(container.querySelector('.v3-gateway-annotation-bar').textContent).toContain('old-page-comment');
    await act(async()=>typeDraft(container.querySelector('.v3-composer textarea'),'retry'));await sendMessageAndFlush();
    expect(api.sendArtifactAnnotations).toHaveBeenCalledTimes(1);
  });

  test('R5 reload same app to new revision during preparation must reject original page snapshot',async()=>{
    const frame=await openGatewayAppInSidebar();const page={path:'/board',revision:'r1'};const c=await followupReady(frame,page);
    await followupCapture(frame,c,page,'old','old-page-comment');await act(async()=>typeDraft(container.querySelector('.v3-composer textarea'),'first'));
    const resolvePoll = await deferPhoneUploadPoll(composerDraftStore);
    await sendMessageAndFlush();
    await followupReady(frame,{path:'/board',revision:'r2'});
    expect(container.textContent).toContain('页面已切换');
    await act(async()=>{resolvePoll({session_id:'abc123',files:[]});await flushPromises();});
    expect(api.sendArtifactAnnotations).not.toHaveBeenCalled();
  });

  test('R5 preclear failure without navigation remains retryable control',async()=>{
    let rejectSend;api.sendArtifactAnnotations.mockImplementationOnce(()=>new Promise((_,r)=>{rejectSend=r;}));const frame=await openGatewayAppInSidebar();const page={path:'/board',revision:'r1'};const c=await followupReady(frame,page);
    await followupCapture(frame,c,page,'old','same-page');await act(async()=>typeDraft(container.querySelector('.v3-composer textarea'),'first'));await sendMessageAndFlush();await act(async()=>{rejectSend(new Error('network'));await flushPromises();});
    await act(async()=>typeDraft(container.querySelector('.v3-composer textarea'),'retry'));await sendMessageAndFlush();expect(api.sendArtifactAnnotations).toHaveBeenCalledTimes(2);
  });

  test('R5 clear during preparation is not undone by late request failure',async()=>{
    let rejectSend;api.sendArtifactAnnotations.mockImplementationOnce(()=>new Promise((_,r)=>{rejectSend=r;}));const frame=await openGatewayAppInSidebar();const page={path:'/board',revision:'r1'};const c=await followupReady(frame,page);
    await followupCapture(frame,c,page,'deleted','deleted-comment');await act(async()=>typeDraft(container.querySelector('.v3-composer textarea'),'first'));
    const resolvePoll = await deferPhoneUploadPoll(composerDraftStore);
    await sendMessageAndFlush();
    await act(async()=>container.querySelector('.v3-gateway-annotation-bar-clear').click());expect(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1')).toBeNull();
    await act(async()=>{resolvePoll({session_id:'abc123',files:[]});await flushPromises();});await vi.waitFor(()=>expect(rejectSend).toBeTypeOf('function'));
    await act(async()=>{rejectSend(new Error('network'));await flushPromises();});
    expect(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1')).toBeNull();
  });


  test('R5 same app reload same page during preparation remains sendable control',async()=>{
    const f=await openGatewayAppInSidebar();const p={path:'/board',revision:'r1'};const c=await followupReady(f,p);await followupCapture(f,c,p,'old','same-page');await act(async()=>typeDraft(container.querySelector('.v3-composer textarea'),'first'));
    const resolvePoll = await deferPhoneUploadPoll(composerDraftStore);
    await sendMessageAndFlush();await followupReady(f,p);await act(async()=>{resolvePoll({session_id:'abc123',files:[]});await flushPromises();});expect(api.sendArtifactAnnotations).toHaveBeenCalledTimes(1);
  });
  test('R5 live drift on original unchanged binding still blocks preparation control',async()=>{
    const f=await openGatewayAppInSidebar();const p={path:'/board',revision:'r1'};const c=await followupReady(f,p);await followupCapture(f,c,p,'old','same-page');await act(async()=>typeDraft(container.querySelector('.v3-composer textarea'),'first'));
    const resolvePoll = await deferPhoneUploadPoll(composerDraftStore);
    await sendMessageAndFlush();await act(async()=>{sdkMessage(f,{type:'catsco.gateway.annotation.page.v1',contract_version:'catsco.gateway-annotation-bridge.v1',session_id:c.session_id,page:{path:'/new',revision:'r2'}});await flushPromises();});await act(async()=>{resolvePoll({session_id:'abc123',files:[]});await flushPromises();});expect(api.sendArtifactAnnotations).not.toHaveBeenCalled();
  });
  test('R5 reload after failure restoration correctly catches page mismatch control',async()=>{
    let reject;api.sendArtifactAnnotations.mockImplementationOnce(()=>new Promise((_,r)=>{reject=r;}));const f=await openGatewayAppInSidebar();const p={path:'/board',revision:'r1'};const c=await followupReady(f,p);await followupCapture(f,c,p,'old','old-page');await act(async()=>typeDraft(container.querySelector('.v3-composer textarea'),'first'));await sendMessageAndFlush();await act(async()=>{reject(new Error('network'));await flushPromises();});await followupReady(f,{path:'/new',revision:'r2'});await act(async()=>typeDraft(container.querySelector('.v3-composer textarea'),'retry'));await sendMessageAndFlush();expect(api.sendArtifactAnnotations).toHaveBeenCalledTimes(1);
  });
  test('R2F over-limit body edit keeps the editable row and states the refusal', async () => {
    const frame = await openGatewayAppInSidebar();
    const page = { path: '/board', revision: 'r1' };
    const connect = await followupReady(frame, page);
    // The 15,802-byte canonical envelope fits. Editing one legal body to
    // 1,990 characters makes the envelope 16,672 bytes, above the 16KiB cap.
    for (let index = 0; index < 3; index += 1) {
      await followupCapture(frame, connect, page, `e${index}`, '批'.repeat(1700));
    }
    const saved = sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1');
    const rowButton = container.querySelector('.v3-gateway-annotation-bar .v3-gateway-annotation-bar-body');
    expect(rowButton).not.toBeNull();
    await act(async () => {
      rowButton.click();
      await Promise.resolve();
    });
    await act(async () => {
      const editInput = container.querySelector('.v3-gateway-annotation-bar-edit');
      expect(editInput).not.toBeNull();
      typeDraft(editInput, '批'.repeat(1990));
    });
    await act(async () => {
      Simulate.keyDown(container.querySelector('.v3-gateway-annotation-bar-edit'), { key: 'Enter' });
    });
    expect(container.textContent).toMatch(/过大|超限|无法保存|未保存|上限|限制|过长/);
    expect(container.querySelector('.v3-gateway-annotation-bar-edit')?.value).toBe('批'.repeat(1990));
    expect(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1')).toBe(saved);
    await act(async () => {
      const editor = container.querySelector('.v3-gateway-annotation-bar-edit');
      typeDraft(editor, 'shortened-comment');
    });
    await act(async () => {
      Simulate.keyDown(container.querySelector('.v3-gateway-annotation-bar-edit'), { key: 'Enter' });
    });
    expect(container.querySelector('.v3-gateway-annotation-bar-edit')).toBeNull();
    expect(sessionStorage.getItem('catsco_gateway_annotation_drafts:v1:1')).toContain('shortened-comment');
  });



});
