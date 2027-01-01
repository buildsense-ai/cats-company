import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  token: 'session-token',
  sessionRevision: 1,
  confirm: vi.fn(),
  notify: vi.fn(),
  onboardingFailed: false,
  connectWS: vi.fn(),
  disconnectWS: vi.fn(),
  getMe: vi.fn(),
  redeemRelayInvite: vi.fn(),
  updateMe: vi.fn(),
}));

vi.mock('../api', () => {
  const api = {
    createRelaySession: vi.fn(),
    getAgentQuota: vi.fn().mockResolvedValue({}),
    getAgents: vi.fn().mockResolvedValue({ agents: [] }),
    getConversations: vi.fn().mockResolvedValue({ conversations: [] }),
    getDevices: vi.fn().mockResolvedValue({ devices: [] }),
    getConversationDevice: vi.fn(),
    confirmConversationDevice: vi.fn(),
    getGroupInfo: vi.fn().mockResolvedValue({}),
    getMe: mocks.getMe,
    getYearReview: vi.fn().mockResolvedValue({}),
    getWikiMemoryAvailability: vi.fn().mockResolvedValue({ enabled: false }),
    getRelayAdminAccess: vi.fn().mockResolvedValue({ allowed: false }),
    getServiceAgentsCatalogAccess: vi.fn().mockResolvedValue({ allowed: false }),
    getRelayConfig: vi.fn().mockResolvedValue({}),
    getUserReferrals: vi.fn().mockResolvedValue({ codes: [] }),
    getRelayUsage: vi.fn().mockResolvedValue({ summary: null }),
    login: vi.fn(),
    openAgent: vi.fn(),
    createGroup: vi.fn(),
    assignProjectTopic: vi.fn().mockResolvedValue({}),
    disbandGroup: vi.fn().mockResolvedValue({}),
    sendMessage: vi.fn(),
    redeemRelayInvite: mocks.redeemRelayInvite,
    unsubscribePush: vi.fn().mockResolvedValue({}),
    updateConversationTitle: vi.fn(),
    updateGroup: vi.fn(),
    updateMe: mocks.updateMe,
  };
  return {
    api,
    setToken: vi.fn((nextToken) => { mocks.token = nextToken; }),
    getToken: () => mocks.token,
    getAuthRevision: () => mocks.sessionRevision,
    isCurrentAuthSession: () => true,
    getPushCleanupRegistrationIDs: () => [],
    connectWS: mocks.connectWS,
    reconnectWS: vi.fn(),
    disconnectWS: mocks.disconnectWS,
    sendWSActiveTopic: vi.fn(),
    sendWSPageFocus: vi.fn(),
    sendWSPageVisibility: vi.fn(),
  };
});

vi.mock('../components/feedback-system', () => ({
  InlineFeedback: ({ children }) => <>{children}</>,
  useFeedback: () => ({ confirm: mocks.confirm, notify: mocks.notify }),
}));

vi.mock('../widgets/account-switcher', () => ({
  default: () => { throw new TypeError('Failed to fetch dynamically imported module: /assets/account-switcher.js'); },
}));

vi.mock('../widgets/workspace-onboarding-card', async (importOriginal) => {
  const { default: Card } = await importOriginal();
  return { default: props => {
    if (mocks.onboardingFailed) throw new Error('Unable to preload CSS for /assets/onboarding.css');
    return <Card {...props} />;
  } };
});

vi.mock('../utils/push-operation', () => ({ enqueuePushOperation: vi.fn(() => Promise.resolve()) }));
vi.mock('../utils/push-tab-coordination', () => ({ pushTabCoordinator: {} }));
vi.mock('../utils/push-session-cleanup', () => ({ cleanupPushForSession: vi.fn() }));
vi.mock('../utils/theme-access', () => ({
  THEME_STORAGE_KEY: 'theme',
  applyDocumentTheme: vi.fn(),
  isLiquidTheme: () => false,
  isLiquidThemeUnlocked: () => false,
  normalizeTheme: () => 'light',
  saveLiquidThemeUnlock: vi.fn(),
  verifyLiquidThemePassword: vi.fn(),
}));

vi.mock('./sidepanel-view', () => ({
  default: ({ activeTopic, additionalSidebarTools, onSelectTopic, onStartAgentTask, onOpenCloudArtifacts, onNewTask }) => (
    <nav data-visible-topic={activeTopic || ''}>
      {additionalSidebarTools}
      <button type="button" onClick={() => onNewTask({ projectId: 12, projectName: 'Website' })}>
        项目内新建任务
      </button>
      <button
        type="button"
        onClick={() => onSelectTopic({
          topicId: 'p2p_1_2',
          name: 'Draft test',
          isGroup: false,
          groupId: undefined,
        })}
      >
        打开测试会话
      </button>
      <button type="button" onClick={() => onOpenCloudArtifacts(7)}>打开新任务应用</button>
      <button
        type="button"
        onClick={() => onStartAgentTask({ uid: 7, display_name: '测试 Agent' })}
      >
        选择 Agent 返回新任务
      </button>
    </nav>
  ),
}));

vi.mock('./skillhub-view', () => ({
  default: ({ viewStateRef }) => {
    if (mocks.skillHubSuspense) throw mocks.skillHubSuspense;
    mocks.skillHubViewStateRef = viewStateRef;
    return <main data-testid="skillhub-view">SkillHub</main>;
  },
}));

vi.mock('./apps-view', () => ({
  default: ({ viewStateRef }) => {
    if (mocks.appsSuspense) throw mocks.appsSuspense;
    mocks.appsViewStateRef = viewStateRef;
    return <main data-testid="apps-view">应用</main>;
  },
}));

vi.mock('./messages-view', () => ({
  default: (props) => {
    mocks.messageProps = props;
    const { composerDraftStore, topic } = props;
    return (
    <>{props.topBar}<textarea
      className="v3-composer-input"
      aria-label="消息草稿"
      data-topic={topic}
      defaultValue={composerDraftStore.inputDrafts.get(topic) || ''}
      onChange={(event) => {
        const value = event.target.value;
        if (value) composerDraftStore.inputDrafts.set(topic, value);
        else composerDraftStore.inputDrafts.delete(topic);
        composerDraftStore.persist?.();
      }}
    /></>
    );
  },
}));

vi.mock('../widgets/standalone-cloud-artifacts-panel', () => ({
  default: (props) => {
    mocks.standaloneProps = props;
    return <button type="button" onClick={() => props.onStartAnnotation({
      id: 'board', title: '看板', url: 'https://artifact.catsco.cc/board/', agent: '7',
    }).catch(error => { mocks.annotationError = error; })}>新建任务并标注</button>;
  },
}));

vi.mock('../widgets/empty-task-composer', () => {
  return {
  default: (props) => {
    mocks.emptyProps = props;
    const { composerDraftStore, draftKey = 'new-task' } = props;
    const key = String(draftKey || 'new-task');
    const inputDrafts = composerDraftStore?.inputDrafts;
    return (
      <div className="cc-empty-composer-wrap">
        <textarea
          className="v3-composer-input"
          aria-label="新任务草稿"
          defaultValue={inputDrafts?.get?.(key) || ''}
          onChange={(event) => {
            const value = event.target.value;
            if (value) inputDrafts?.set?.(key, value);
            else inputDrafts?.delete?.(key);
            composerDraftStore?.persist?.();
          }}
        />
      </div>
    );
  },
  };
});
vi.mock('../widgets/catsco-download-modal', () => ({ default: () => null }));
vi.mock('../widgets/desktop-connect-modal', () => ({
  default: ({ initialMode, onClose, onConnected, draftDeviceId, onDraftDeviceChange }) => (
    <section data-testid="desktop-connect-modal" data-mode={initialMode} data-draft-device={draftDeviceId}>
      <button type="button" onClick={onClose}>关闭桌面端</button>
      <button type="button" onClick={() => onConnected({})}>桌面端连接成功</button>
      {onDraftDeviceChange && <>
        <button type="button" onClick={() => onDraftDeviceChange('office')}>选择电脑</button>
        <button type="button" onClick={() => onDraftDeviceChange('')}>选择云端</button>
      </>}
    </section>
  ),
}));
vi.mock('../widgets/feedback-modal', () => ({ default: () => null }));
vi.mock('../widgets/relay-access-modal', () => ({
  default: ({ onClose, initialPlanChooserOpen = false }) => (
    <section data-testid="relay-access-modal" data-plan-chooser={String(initialPlanChooserOpen)}>
      <button type="button" onClick={onClose}>关闭套餐与权益</button>
    </section>
  ),
}));

import TinodeWeb from './tinode-web';
import { api, sendWSActiveTopic } from '../api';
import {
  readComposerInputDraft,
  readComposerAttachmentDraft,
  readComposerDraftRevision,
  readComposerPhoneUploadSession,
  readComposerTaskContextDraft,
  writeComposerAttachmentDraft,
} from '../utils/composer-draft-storage';
import { workspaceOnboardingStorageKey } from '../utils/workspace-onboarding';

let container;
let root;

function renderWorkspace(location = { pathname: '/', search: '', hash: '' }) {
  root.render(<TinodeWeb location={location} />);
}

async function openLibraryTab(tab) {
  if (!container.querySelector('.cc-library-workspace')) {
    await act(async () => container.querySelector('[aria-label="打开应用与能力"]').click());
  }
  const button = container.querySelector(`#cc-library-${tab}-tab`);
  if (button.getAttribute('aria-selected') !== 'true') {
    await act(async () => button.click());
  }
}

async function selectTestConversation() {
  await act(async () => {
    Simulate.click([...container.querySelectorAll('button')]
      .find((button) => button.textContent === '打开测试会话'));
    await Promise.resolve();
  });
}

async function openOnboardingFromSettings() {
  const desktop = container.querySelector('[data-testid="desktop-connect-modal"]');
  if (desktop) await act(async () => desktop.querySelector('button').click());
  const profileTrigger = container.querySelector('[aria-label="cats，打开个人菜单"]');
  await act(async () => profileTrigger.click());
  const guide = [...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent.trim() === '新手指引');
  await act(async () => guide.click());
}

async function openOnboardingReplayFromSettingsEntry() {
  await selectTestConversation();
  await vi.waitFor(() => expect(container.querySelector('[aria-label="消息草稿"][data-topic="p2p_1_2"]')).not.toBeNull());
  await openOnboardingFromSettings();
  await vi.waitFor(() => expect(document.querySelector('#workspace-onboarding-title')).not.toBeNull());
  expect(container.querySelector('[aria-label="消息草稿"][data-topic="p2p_1_2"]')).not.toBeNull();
}

beforeEach(() => {
  mocks.token = 'session-token';
  mocks.sessionRevision = 1;
  mocks.confirm.mockReset().mockResolvedValue(false);
  mocks.notify.mockClear();
  mocks.onboardingFailed = false;
  mocks.annotationError = null;
  mocks.messageProps = null;
  mocks.emptyProps = null;
  mocks.standaloneProps = null;
  mocks.appsSuspense = null;
  mocks.skillHubSuspense = null;
  api.createGroup.mockReset().mockResolvedValue({ group: { id: 901, name: '标注任务', member_count: 2 }, topic: 'grp_901' });
  api.sendMessage.mockReset();
  api.openAgent.mockReset();
  api.getConversationDevice.mockReset().mockResolvedValue({
    status: 'unspecified', revision: 'r1', devices: [{ deviceId: 'office', routable: true, ownerUserId: 'usr1' }],
  });
  api.confirmConversationDevice.mockReset().mockResolvedValue({
    status: 'selected', selected_device_id: 'office', selected_owner_uid: 1, revision: 'r2',
  });
  api.disbandGroup.mockReset().mockResolvedValue({});
  api.getYearReview.mockReset().mockResolvedValue({});
  mocks.getMe.mockReset().mockResolvedValue({ uid: 1, username: 'cats', created_at: '2026-01-01T00:00:00Z' });
  mocks.redeemRelayInvite.mockReset().mockResolvedValue({ ok: true });
  mocks.updateMe.mockReset().mockResolvedValue({ uid: 1, username: 'cats', display_name: 'Cats' });
  window.matchMedia = vi.fn(() => ({ matches: false }));
  sessionStorage.setItem('oc_user', JSON.stringify({ uid: 1, username: 'cats' }));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  localStorage.clear();
  sessionStorage.clear();
});

function setCachedUser(createdAt) {
  const profile = { uid: 1, username: 'cats', created_at: createdAt };
  mocks.getMe.mockResolvedValue(profile);
  sessionStorage.setItem('oc_user', JSON.stringify(profile));
}

test.each([
  ['agent_task', 2, '电脑', 'computers'],
  ['agent_task', 3, '设备与授权', 'group-devices'],
  ['group', 2, '设备与授权', 'group-devices'],
])('restores the device entry for %s with %i members from group metadata', async (kind, count, label, mode) => {
  localStorage.setItem('v3_last_topic:1', 'grp_901');
  await act(async () => renderWorkspace());
  await act(async () => mocks.messageProps.onDeviceGroupLoaded('grp_901', { kind, member_count: count }, [
    { user_id: 1 }, { user_id: 7, is_bot: true },
  ]));
  const trigger = container.querySelector('.cc-device-trigger');
  expect(trigger.getAttribute('aria-label')).toBe(label);
  await act(async () => trigger.click());
  expect(container.querySelector('[data-testid="desktop-connect-modal"]').dataset.mode).toBe(mode);
});

test.each([false, true])('restores the saved Agent only for a draft with content (%s)', async (withContent) => {
  sessionStorage.setItem('catsco_composer_drafts:v1:1', JSON.stringify({
    inputDrafts: withContent ? [['new-task', '真实草稿']] : [],
    taskContextDrafts: [['new-task', { agent: { uid: 99 }, projectId: 0, projectName: '' }]],
    updatedAt: Date.now(),
  }));
  await act(async () => renderWorkspace());
  expect(mocks.emptyProps.initialAgent?.uid || null).toBe(withContent ? 99 : null);
});

test('opens the inline new-task page and updates its Agent without losing the project context', async () => {
  await act(async () => renderWorkspace());
  await selectTestConversation();
  await act(async () => {
    Simulate.click([...container.querySelectorAll('button')]
      .find((button) => button.textContent === '项目内新建任务'));
  });
  expect(mocks.emptyProps).not.toBeNull();
  const draftKey = mocks.emptyProps.draftKey;
  await act(async () => {
    mocks.emptyProps.onSelectedAgentChange({ uid: 22, display_name: '运营助手' });
  });
  expect(mocks.emptyProps.initialAgent.uid).toBe(22);
  await act(async () => {
    mocks.emptyProps.onSelectedAgentChange({ uid: 23, display_name: '代码助手' });
  });
  expect(mocks.emptyProps.initialAgent.uid).toBe(23);
  expect(mocks.emptyProps.draftKey).toBe(draftKey);
  expect(mocks.emptyProps.composerDraftStore.taskContextDrafts.get(draftKey)).toMatchObject({
    agent: { uid: 23 }, projectId: 12, projectName: 'Website',
  });
  expect(api.createGroup).not.toHaveBeenCalled();
  expect(api.sendMessage).not.toHaveBeenCalled();
});

test.each([
  ['项目内新建任务', { agent: null, projectId: 12, projectName: 'Website' }],
  ['选择 Agent 返回新任务', { agent: { uid: 7 }, projectId: 0, projectName: '' }],
])('keeps the original draft context until discarding through %s', async (entry, destination) => {
  const key = 'new-task';
  const originalAgent = { uid: 99, display_name: '旧草稿助手' };
  const firstSend = 'catsco_composer_drafts:v1:first:1:new-task';
  sessionStorage.setItem(firstSend, 'pending');
  const attachments = [{ name: 'draft.pdf', type: 'file' }];
  const phoneUploadSession = { session_id: 'existing-upload' };
  sessionStorage.setItem('catsco_composer_drafts:v1:1', JSON.stringify({
    inputDrafts: [[key, '发给原来助手的草稿']],
    attachmentDrafts: [[key, attachments]],
    phoneUploadSessions: [[key, phoneUploadSession]],
    taskContextDrafts: [[key, { agent: originalAgent, projectId: 95, projectName: '原项目' }]],
    updatedAt: Date.now(),
  }));
  await act(async () => renderWorkspace());
  const store = mocks.emptyProps.composerDraftStore;
  const oldRevision = readComposerDraftRevision(store, key);
  await openLibraryTab('skills');
  const openNewTask = () => [...container.querySelectorAll('button')]
    .find(button => button.textContent === entry).click();
  await act(async () => openNewTask());

  expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ cancelLabel: '继续编辑草稿' }));
  expect(mocks.emptyProps.initialAgent.uid).toBe(originalAgent.uid);
  expect(readComposerInputDraft(store, key)).toBe('发给原来助手的草稿');
  expect(readComposerAttachmentDraft(store, key)).toEqual(attachments);
  expect(readComposerPhoneUploadSession(store, key)).toEqual(phoneUploadSession);
  expect(readComposerTaskContextDraft(store, key)).toMatchObject({ agent: originalAgent, projectId: 95 });
  expect(readComposerDraftRevision(store, key)).toBe(oldRevision);
  expect(sessionStorage.getItem(firstSend)).toBe('pending');

  mocks.confirm.mockResolvedValueOnce(true);
  await act(async () => openNewTask());
  expect(container.querySelector('textarea[aria-label="新任务草稿"]').value).toBe('');
  expect(readComposerAttachmentDraft(store, key)).toEqual([]);
  expect(readComposerPhoneUploadSession(store, key)).toBeNull();
  expect(readComposerTaskContextDraft(store, key)).toMatchObject(destination);
  expect(sessionStorage.getItem(firstSend)).toBeNull();
  expect(readComposerDraftRevision(store, key)).toBeGreaterThan(oldRevision);
  expect(api.createGroup).not.toHaveBeenCalled();
  expect(api.sendMessage).not.toHaveBeenCalled();
});

test.each([false, true])('discards the draft after the Agent wheel settles only in the same auth session (%s)', async (sessionChanged) => {
  const key = 'new-task';
  const draftText = '尚未发送的任务内容';
  sessionStorage.setItem('catsco_composer_drafts:v1:1', JSON.stringify({
    inputDrafts: [[key, draftText]],
    taskContextDrafts: [[key, { agent: { uid: 99 }, projectId: 95, projectName: '原项目' }]],
    updatedAt: Date.now(),
  }));
  await act(async () => renderWorkspace());
  const store = mocks.emptyProps.composerDraftStore;

  let resolveConfirmation;
  mocks.confirm.mockReturnValueOnce(new Promise((resolve) => { resolveConfirmation = resolve; }));
  await act(async () => [...container.querySelectorAll('button')]
    .find((button) => button.textContent === '项目内新建任务').click());
  expect(mocks.confirm).toHaveBeenCalledTimes(1);

  // The wheel can finish selecting after the confirmation is already visible.
  await act(async () => mocks.emptyProps.onSelectedAgentChange({ uid: 22, display_name: '相邻助手' }));
  if (sessionChanged) mocks.sessionRevision += 1;
  await act(async () => resolveConfirmation(true));

  expect(readComposerInputDraft(store, key)).toBe(sessionChanged ? draftText : '');
  expect(readComposerTaskContextDraft(store, key)).toMatchObject(sessionChanged
    ? { agent: { uid: 22 }, projectId: 95 }
    : { agent: null, projectId: 12 });
  expect(api.createGroup).not.toHaveBeenCalled();
});

test('marks only the displayed conversation active and starts a fresh SkillHub visit from the sidebar', async () => {
  await act(async () => renderWorkspace());
  await selectTestConversation();
  expect(container.querySelector('nav').dataset.visibleTopic).toBe('p2p_1_2');
  expect(sendWSActiveTopic).toHaveBeenLastCalledWith('p2p_1_2');
  for (const [tab, refKey] of [['apps', 'appsViewStateRef'], ['skills', 'skillHubViewStateRef']]) {
    await openLibraryTab(tab);
    expect(container.querySelector('nav').dataset.visibleTopic).toBe('');
    expect(sendWSActiveTopic).toHaveBeenLastCalledWith('');
    const holder = mocks[refKey];
    expect(holder).toBeTruthy();
    holder.current = { query: 'saved browse query', catalogueCategory: 'recommended' };
    await selectTestConversation();
    expect(container.querySelector('nav').dataset.visibleTopic).toBe('p2p_1_2');
    expect(sendWSActiveTopic).toHaveBeenLastCalledWith('p2p_1_2');
    await act(async () => container.querySelector('[aria-label="打开应用与能力"]').click());
    expect(container.querySelector(`#cc-library-${tab}-tab`).getAttribute('aria-selected')).toBe('true');
    expect(mocks[refKey]).toBe(holder);
    if (tab === 'skills') expect(holder.current).toBeNull();
    else expect(holder.current.query).toBe('saved browse query');
    await selectTestConversation();
  }
  expect(mocks.appsViewStateRef).not.toBe(mocks.skillHubViewStateRef);

  await openLibraryTab('apps');
  const tabs = container.querySelector('.cc-library-tabs');
  const appsTab = tabs.querySelector('#cc-library-apps-tab');
  appsTab.focus();
  await act(async () => appsTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })));
  expect(container.querySelector('.cc-library-tabs')).toBe(tabs);
  expect(document.activeElement.id).toBe('cc-library-skills-tab');
  expect(document.activeElement.getAttribute('aria-selected')).toBe('true');
  expect(container.querySelectorAll('[aria-label="打开应用与能力"]')).toHaveLength(1);
});

test('opens the combined computer panel without changing the conversation when a desktop connects', async () => {
  await act(async () => renderWorkspace());
  await selectTestConversation();
  await act(async () => mocks.messageProps.onActiveAgentChange({ uid: 2, display_name: '测试助手' }));
  await act(async () => container.querySelector('.cc-device-trigger').click());
  const panel = container.querySelector('[data-testid="desktop-connect-modal"]');
  expect(panel.dataset.mode).toBe('computers');
  await act(async () => [...panel.querySelectorAll('button')].find(button => button.textContent === '桌面端连接成功').click());
  expect(container.querySelector('[data-testid="desktop-connect-modal"]')).toBe(panel);
  expect(container.querySelector('nav').dataset.visibleTopic).toBe('p2p_1_2');
});

async function prepareDraftWithDevice() {
  await act(async () => renderWorkspace());
  await act(async () => mocks.emptyProps.onSelectedAgentChange({ uid: 7 }));
  await act(async () => container.querySelector('.cc-device-trigger').click());
  const panel = container.querySelector('[data-testid="desktop-connect-modal"]');
  await act(async () => [...panel.querySelectorAll('button')].find(b => b.textContent === '选择电脑').click());
  expect(panel.dataset.draftDevice).toBe('office');
  expect(api.createGroup).not.toHaveBeenCalled();
  return panel;
}

test.each([null, { uid: 9 }])('restores a computer-only draft after reload, including before an Agent is available (%j)', async (agent) => {
  sessionStorage.setItem('catsco_composer_drafts:v1:1', JSON.stringify({
    taskContextDrafts: [['new-task', { agent, deviceId: 'office' }]],
    updatedAt: Date.now(),
  }));
  await act(async () => renderWorkspace());
  expect(mocks.emptyProps.initialAgent?.uid || null).toBe(agent?.uid || null);
  await act(async () => container.querySelector('.cc-device-trigger').click());
  expect(container.querySelector('[data-testid="desktop-connect-modal"]').dataset.draftDevice).toBe('office');
  await act(async () => mocks.emptyProps.onSelectedAgentChange({ uid: 7 }));
  await mocks.emptyProps.onResolveAgentTopic({ uid: 7 });
  expect(api.confirmConversationDevice).toHaveBeenCalledExactlyOnceWith('grp_901', 7, 'office', 'r1');
});

test('applies this draft’s computer before returning a task for its first message and starts the next draft on cloud', async () => {
  const panel = await prepareDraftWithDevice();
  const topic = await mocks.emptyProps.onResolveAgentTopic({ uid: 7 }, { text: '检查电脑上的文件' });
  expect(topic.topicId).toBe('grp_901');
  expect(api.confirmConversationDevice).toHaveBeenCalledExactlyOnceWith('grp_901', 7, 'office', 'r1');
  await act(async () => panel.querySelector('button').click());
  await act(async () => [...container.querySelectorAll('button')].find(b => b.textContent === '项目内新建任务').click());
  expect(readComposerTaskContextDraft(mocks.emptyProps.composerDraftStore, 'new-task')?.deviceId).toBeUndefined();
  await mocks.emptyProps.onResolveAgentTopic({ uid: 9 }, { text: '测试下一次任务' });
  expect(api.getConversationDevice).toHaveBeenCalledTimes(1);
});

test('preserves a device draft if the PC goes offline and retries after the device becomes available', async () => {
  await prepareDraftWithDevice();
  api.getConversationDevice.mockResolvedValueOnce({ status: 'unspecified', revision: 'r1', devices: [] });
  await expect(mocks.emptyProps.onResolveAgentTopic({ uid: 7 })).rejects.toThrow('所选电脑已离线');
  expect(api.disbandGroup).toHaveBeenCalledWith(901);
  expect(api.confirmConversationDevice).not.toHaveBeenCalled();
  expect(readComposerTaskContextDraft(mocks.emptyProps.composerDraftStore, 'new-task').deviceId).toBe('office');
  await mocks.emptyProps.onResolveAgentTopic({ uid: 7 });
  expect(api.createGroup).toHaveBeenCalledTimes(2);
  expect(api.confirmConversationDevice).toHaveBeenCalledTimes(1);
});

test('reconciles an uncertain device confirmation when retrying the same task with cloud', async () => {
  const panel = await prepareDraftWithDevice();
  api.confirmConversationDevice.mockRejectedValueOnce(new Error('timeout'));
  api.disbandGroup.mockRejectedValueOnce(new Error('unavailable'));
  await expect(mocks.emptyProps.onResolveAgentTopic({ uid: 7 })).rejects.toThrow('任务设备尚未确认');
  await act(async () => [...panel.querySelectorAll('button')].find(b => b.textContent === '选择云端').click());
  api.getConversationDevice.mockResolvedValueOnce({ status: 'selected', selected_device_id: 'office', selected_owner_uid: 1, revision: 'r2' });
  api.confirmConversationDevice.mockResolvedValueOnce({ status: 'unspecified', selected_device_id: '' });
  await mocks.emptyProps.onResolveAgentTopic({ uid: 7 });
  expect(api.confirmConversationDevice).toHaveBeenLastCalledWith('grp_901', 7, '', 'r2');
  expect(api.createGroup).toHaveBeenCalledTimes(1);
});

test('does not write or disband using another session after reading the draft device list', async () => {
  await prepareDraftWithDevice();
  api.getConversationDevice.mockImplementationOnce(async () => {
    mocks.sessionRevision++;
    return {};
  });
  await expect(mocks.emptyProps.onResolveAgentTopic({ uid: 7 })).rejects.toThrow('任务已切换');
  expect(api.confirmConversationDevice).not.toHaveBeenCalled();
  expect(api.disbandGroup).not.toHaveBeenCalled();
});

test.each([
  ['apps', 'appsSuspense', false],
  ['apps', 'appsSuspense', true],
  ['skills', 'skillHubSuspense', false],
  ['skills', 'skillHubSuspense', true],
])('cancels %s loading on navigation (%s, handoff already started: %s)', async (tab, suspenseKey, completed) => {
  let resolvePage;
  const pendingPage = new Promise(resolve => { resolvePage = resolve; });
  const animations = [];
  const originalAnimate = Object.getOwnPropertyDescriptor(Element.prototype, 'animate');
  const bounds = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ left: 10, top: 20, width: 300, height: 200 });
  Object.defineProperty(Element.prototype, 'animate', { configurable: true, value: vi.fn(() => {
    const animation = { finished: new Promise(() => {}), cancel: vi.fn() };
    animations.push(animation);
    return animation;
  }) });
  try {
    await act(async () => renderWorkspace());
    await selectTestConversation();
    mocks[suspenseKey] = pendingPage;
    await openLibraryTab(tab);
    const region = container.querySelector('.v3-main-content');
    const loader = region.querySelector('.cc-loading-state');
    expect(loader).not.toBeNull();
    // JSDOM does not run the CSS reveal animation; model its visible frame.
    loader.style.opacity = '1';
    if (completed) {
      await act(async () => {
        mocks[suspenseKey] = null;
        resolvePage();
      });
      expect(container.querySelector('.v3-main-content')).toBe(region);
      expect(document.querySelector('.cc-loading-handoff')).not.toBeNull();
      expect(animations.length).toBeGreaterThan(0);
    }
    await selectTestConversation();
    expect(container.querySelector('[aria-label="消息草稿"]')).not.toBeNull();
    expect(document.querySelector('.cc-loading-handoff')).toBeNull();
    if (completed) animations.forEach(animation => expect(animation.cancel).toHaveBeenCalled());
    else expect(animations).toHaveLength(0);
  } finally {
    await act(async () => {
      mocks[suspenseKey] = null;
      resolvePage();
      root.render(null);
    });
    bounds.mockRestore();
    if (originalAnimate) Object.defineProperty(Element.prototype, 'animate', originalAnimate);
    else delete Element.prototype.animate;
  }
});

test('a missing automatic welcome module leaves the restored chat usable without dismissing the guide', async () => {
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    mocks.onboardingFailed = true;
    setCachedUser('2026-09-18T00:00:01Z');
    localStorage.setItem('v3_last_topic:1', 'p2p_1_2');
    await act(async () => renderWorkspace());
    await vi.waitFor(() => expect(consoleError).toHaveBeenCalled());
    expect(container.querySelector('[aria-label="消息草稿"]')?.dataset.topic).toBe('p2p_1_2');
    expect(localStorage.getItem(workspaceOnboardingStorageKey(1))).toBeNull();
    expect(mocks.notify).not.toHaveBeenCalled();
    mocks.onboardingFailed = false;
    await openOnboardingFromSettings();
    await vi.waitFor(() => expect(document.querySelector('#workspace-onboarding-title')).not.toBeNull());
  } finally {
    consoleError.mockRestore();
  }
});

test('repeated switcher load failures keep the same conversation and its unsent input mounted', async () => {
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await act(async () => renderWorkspace());
    await selectTestConversation();
    const textarea = container.querySelector('[aria-label="消息草稿"]');
    textarea.value = '保留未发送的内容';
    const trigger = container.querySelector('[aria-label="cats，打开个人菜单"]');
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      await act(async () => trigger.click());
      const switcher = [...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent.trim() === '切换账号');
      await act(async () => switcher.click());
      await vi.waitFor(() => expect(mocks.notify).toHaveBeenCalledTimes(attempt));
      expect(mocks.notify).toHaveBeenLastCalledWith(expect.objectContaining({ message: expect.stringContaining('切换账号加载失败') }));
      expect(document.activeElement).toBe(trigger);
      expect(container.querySelector('[aria-label="消息草稿"]')).toBe(textarea);
      expect(textarea.value).toBe('保留未发送的内容');
    }
  } finally {
    consoleError.mockRestore();
  }
});

test('shows the onboarding card once for a new account entering the workspace', async () => {
  setCachedUser('2026-09-18T00:00:01Z');
  await act(async () => {
    renderWorkspace();
    await Promise.resolve();
    await Promise.resolve();
  });

  await vi.waitFor(() => expect(document.querySelector('#workspace-onboarding-title')).not.toBeNull());
  expect(container.querySelector('[data-testid="desktop-connect-modal"]')).toBeNull();
});

test('preserves new-account eligibility after completing the name onboarding', async () => {
  setCachedUser('2026-09-18T00:00:01Z');
  mocks.updateMe.mockResolvedValue({ uid: 1, username: 'cats', display_name: 'Alex' });

  await act(async () => {
    renderWorkspace({ pathname: '/onboarding/name', search: '', hash: '' });
    await Promise.resolve();
    await Promise.resolve();
  });

  const input = container.querySelector('#catsco-display-name');
  const valueSetter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value',
  ).set;
  await act(async () => {
    valueSetter.call(input, 'Alex');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    container.querySelector('form').dispatchEvent(new Event('submit', {
      bubbles: true,
      cancelable: true,
    }));
    await Promise.resolve();
  });

  await act(async () => {
    renderWorkspace();
    await Promise.resolve();
  });

  await vi.waitFor(() => expect(document.querySelector('#workspace-onboarding-title')).not.toBeNull());
  expect(JSON.parse(sessionStorage.getItem('oc_user'))).toMatchObject({
    display_name: 'Alex',
    created_at: '2026-09-18T00:00:01Z',
  });
});

test('shows onboarding for an eligible new account over a restored active conversation', async () => {
  setCachedUser('2026-09-18T00:00:01Z');
  localStorage.setItem('v3_last_topic:1', JSON.stringify({
    topicId: 'p2p_1_2',
    name: 'Restored conversation',
    isGroup: false,
  }));

  await act(async () => {
    renderWorkspace();
    await Promise.resolve();
    await Promise.resolve();
  });

  await vi.waitFor(() => expect(document.querySelector('#workspace-onboarding-title')).not.toBeNull());
  expect(container.querySelector('[aria-label="消息草稿"]')?.dataset.topic).toBe('p2p_1_2');
  expect(container.querySelector('[aria-label="新任务草稿"]')).toBeNull();
});

test('restores empty-workspace composer focus after automatic onboarding closes', async () => {
  setCachedUser('2026-09-18T00:00:01Z');
  await act(async () => {
    renderWorkspace();
    await Promise.resolve();
    await Promise.resolve();
  });

  await vi.waitFor(() => expect(document.querySelector('#workspace-onboarding-title')).not.toBeNull());
  const composer = container.querySelector('[aria-label="新任务草稿"]');
  await act(async () => {
    document.querySelector('[aria-label="稍后设置助手"]').click();
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });

  expect(document.querySelector('#workspace-onboarding-title')).toBeNull();
  expect(document.activeElement).toBe(composer);
});

test('does not repeat onboarding after its plan chooser handoff closes', async () => {
  setCachedUser('2026-09-18T00:00:01Z');

  await act(async () => {
    renderWorkspace();
    await Promise.resolve();
    await Promise.resolve();
  });

  await vi.waitFor(() => expect(document.querySelector('#workspace-onboarding-title')).not.toBeNull());
  const planButton = [...document.querySelectorAll('button')]
    .find((button) => button.textContent.includes('查看套餐'));
  await act(async () => {
    planButton.click();
  });

  await vi.waitFor(() => expect(container.querySelector('[data-testid="relay-access-modal"]')?.dataset.planChooser).toBe('true'));
  expect(localStorage.getItem(workspaceOnboardingStorageKey(1))).toBe('dismissed');

  await act(async () => {
    container.querySelector('[data-testid="relay-access-modal"] button').click();
  });
  expect(document.querySelector('#workspace-onboarding-title')).toBeNull();
});

test('does not automatically show onboarding for an existing account', async () => {
  setCachedUser('2026-09-17T23:59:59Z');

  await act(async () => {
    renderWorkspace();
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(document.querySelector('#workspace-onboarding-title')).toBeNull();
});

test('keeps download mode and defers onboarding when a new account arrives through the download deep link', async () => {
  setCachedUser('2026-09-18T00:00:01Z');

  await act(async () => {
    renderWorkspace({ pathname: '/', search: '?open=download', hash: '' });
    await Promise.resolve();
    await Promise.resolve();
  });

  await vi.waitFor(() => expect(container.querySelector('[data-testid="desktop-connect-modal"]')?.dataset.mode).toBe('download'));
  expect(document.querySelector('.cc-workspace-onboarding-card[open]')).toBeNull();

  await act(async () => {
    container.querySelector('[data-testid="desktop-connect-modal"] button').click();
  });
  await vi.waitFor(() => expect(document.querySelector('#workspace-onboarding-title')).not.toBeNull());
});

test('shows automatic onboarding after a download deep link connects a desktop without an Agent', async () => {
  setCachedUser('2026-09-18T00:00:01Z');

  await act(async () => {
    renderWorkspace({ pathname: '/', search: '?open=download', hash: '' });
    await Promise.resolve();
    await Promise.resolve();
  });

  const desktopModal = container.querySelector('[data-testid="desktop-connect-modal"]');
  expect(desktopModal).not.toBeNull();
  expect(document.querySelector('#workspace-onboarding-title')).toBeNull();
  await act(async () => {
    [...desktopModal.querySelectorAll('button')]
      .find((button) => button.textContent === '桌面端连接成功').click();
    await Promise.resolve();
  });

  expect(container.querySelector('[data-testid="desktop-connect-modal"]')).toBeNull();
  await vi.waitFor(() => expect(document.querySelectorAll('#workspace-onboarding-title')).toHaveLength(1));
});

test('opens the same onboarding card from the bottom-left settings entry', async () => {
  setCachedUser('2026-09-18T00:00:01Z');

  await act(async () => {
    renderWorkspace({ pathname: '/', search: '?open=download', hash: '' });
    await Promise.resolve();
    await Promise.resolve();
  });

  const desktopModal = container.querySelector('[data-testid="desktop-connect-modal"]');
  expect(desktopModal).not.toBeNull();
  await openOnboardingFromSettings();

  expect(container.querySelector('[data-testid="desktop-connect-modal"]')).toBeNull();
  await vi.waitFor(() => expect(document.querySelectorAll('#workspace-onboarding-title')).toHaveLength(1));
});

test('keeps exactly one onboarding card when replaying the local onboarding preview', async () => {
  setCachedUser('2026-09-17T23:59:59Z');
  localStorage.setItem('v3_last_topic:1', JSON.stringify({
    topicId: 'p2p_restored_preview',
    name: 'Restored preview conversation',
    isGroup: false,
  }));
  await act(async () => {
    renderWorkspace({ pathname: '/', search: '?onboarding_preview=1&open=download', hash: '' });
    await Promise.resolve();
    await Promise.resolve();
  });

  // The preview flag must replace the restored message view with the new-task workspace.
  expect(container.querySelector('[aria-label="消息草稿"]')).toBeNull();
  expect(container.querySelector('[aria-label="新任务草稿"]')).not.toBeNull();

  const desktopModal = await vi.waitFor(() => {
    const modal = container.querySelector('[data-testid="desktop-connect-modal"]');
    expect(modal).not.toBeNull();
    return modal;
  });
  expect(document.querySelector('#workspace-onboarding-title')).toBeNull();
  await openOnboardingFromSettings();

  expect(container.querySelector('[data-testid="desktop-connect-modal"]')).toBeNull();
  await vi.waitFor(() => expect(document.querySelectorAll('#workspace-onboarding-title')).toHaveLength(1));
  await act(async () => {
    document.querySelector('[aria-label="稍后设置助手"]').click();
  });
  expect(document.querySelector('#workspace-onboarding-title')).toBeNull();
});

test('replays onboarding from settings over an active conversation and redeems a package invite', async () => {
  setCachedUser('2026-09-17T23:59:59Z');
  await act(async () => renderWorkspace());
  await openOnboardingReplayFromSettingsEntry();

  expect(container.querySelector('[data-testid="desktop-connect-modal"]')).toBeNull();
  expect(document.querySelectorAll('#workspace-onboarding-title')).toHaveLength(1);
  await act(async () => {
    Simulate.click([...document.querySelectorAll('button')]
      .find((button) => button.textContent.includes('兑换套餐邀请码')));
  });
  const input = document.querySelector('#workspace-onboarding-invite');
  await act(async () => {
    Simulate.change(input, { target: { value: 'replay-123' } });
  });
  await act(async () => {
    Simulate.submit(input.closest('form'));
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(mocks.redeemRelayInvite).toHaveBeenCalledWith('replay-123');
  expect(document.querySelector('#workspace-invite-title')?.textContent).toBe('兑换成功');
});

test.each(['Escape', 'close button'])('restores active conversation composer focus when replay onboarding closes via %s', async (method) => {
  setCachedUser('2026-09-17T23:59:59Z');
  await act(async () => renderWorkspace());
  await openOnboardingReplayFromSettingsEntry();
  const composer = container.querySelector('[aria-label="消息草稿"]');
  expect(composer).not.toBeNull();

  const dialog = document.querySelector('dialog.cc-workspace-onboarding-card');
  await act(async () => {
    if (method === 'Escape') {
      dialog.dispatchEvent(new Event('cancel', { bubbles: true, cancelable: true }));
    } else {
      dialog.querySelector('[aria-label="稍后设置助手"]').click();
    }
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });

  expect(document.querySelector('#workspace-onboarding-title')).toBeNull();
  expect(document.activeElement).toBe(composer);
});

test('restores SkillHub entry focus when onboarding replay closes over SkillHub', async () => {
  setCachedUser('2026-09-17T23:59:59Z');
  await act(async () => renderWorkspace());
  const skillHubEntry = container.querySelector('[aria-label="打开应用与能力"]');
  await openLibraryTab('skills');
  expect(container.querySelector('[data-testid="skillhub-view"]')).not.toBeNull();

  const profileTrigger = container.querySelector('[aria-label="cats，打开个人菜单"]');
  await act(async () => profileTrigger.click());
  const desktopEntry = [...document.querySelectorAll('[role="menuitem"]')]
    .find((item) => item.textContent.includes('CatsCo 桌面端'));
  await act(async () => desktopEntry.click());
  const desktopModal = await vi.waitFor(() => {
    const modal = container.querySelector('[data-testid="desktop-connect-modal"]');
    expect(modal).not.toBeNull();
    return modal;
  });
  await openOnboardingFromSettings();
  await vi.waitFor(() => expect(document.querySelector('#workspace-onboarding-title')).not.toBeNull());

  await act(async () => {
    document.querySelector('[aria-label="稍后设置助手"]').click();
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });

  expect(document.querySelector('#workspace-onboarding-title')).toBeNull();
  expect(container.querySelector('[data-testid="skillhub-view"]')).not.toBeNull();
  expect(document.activeElement).toBe(skillHubEntry);
});

test('replays onboarding from the settings entry over an active conversation and opens the plan chooser', async () => {
  setCachedUser('2026-09-17T23:59:59Z');
  await act(async () => renderWorkspace());
  await openOnboardingReplayFromSettingsEntry();

  await act(async () => {
    [...document.querySelectorAll('button')]
      .find((button) => button.textContent.includes('查看套餐')).click();
  });

  await vi.waitFor(() => expect(container.querySelector('[data-testid="relay-access-modal"]')?.dataset.planChooser).toBe('true'));
  expect(document.querySelector('#workspace-onboarding-title')).toBeNull();
  expect(localStorage.getItem(workspaceOnboardingStorageKey(1))).toBe('dismissed');
});

test('shows the new-account onboarding card after the relay deep link is closed', async () => {
  setCachedUser('2026-09-18T00:00:01Z');

  await act(async () => {
    renderWorkspace({ pathname: '/', search: '?open=relay', hash: '' });
    await Promise.resolve();
    await Promise.resolve();
  });

  const relay = container.querySelector('[data-testid="relay-access-modal"]');
  expect(relay).not.toBeNull();
  expect(document.querySelector('#workspace-onboarding-title')).toBeNull();

  await act(async () => {
    relay.querySelector('button').click();
  });

  await vi.waitFor(() => expect(document.querySelector('#workspace-onboarding-title')).not.toBeNull());
});

test.each(['Escape', 'close button', 'cancel button'])('returns focus to the desktop profile entry after settings closes via %s', async (method) => {
  await act(async () => renderWorkspace());
  const trigger = container.querySelector('[aria-label="cats，打开个人菜单"]');
  expect(trigger).not.toBeNull();
  trigger.focus();
  await act(async () => trigger.click());
  const settings = [...document.querySelectorAll('[role="menuitem"]')]
    .find((item) => item.textContent.includes('设置与资料'));
  settings.focus();
  await act(async () => settings.click());
  expect(settings.isConnected).toBe(false);
  const dialog = container.querySelector('.oc-profile-editor-modal');
  expect(dialog).not.toBeNull();
  expect(dialog.contains(document.activeElement)).toBe(true);
  await act(async () => {
    if (method === 'Escape') {
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Escape', bubbles: true, cancelable: true,
      }));
    } else {
      dialog.querySelector(method === 'close button'
        ? '.oc-profile-editor-close' : '.oc-profile-editor-actions .oc-btn-default').click();
    }
  });
  expect(container.querySelector('.oc-profile-editor-modal')).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(trigger.closest('[inert]')).toBeNull();
  expect(document.querySelector('[aria-label="账号菜单"]')).toBeNull();
});

test.each([{ ctrlKey: true }, { metaKey: true }])('keeps search shortcuts inside an active modal workflow (%j)', async (modifier) => {
  await act(async () => renderWorkspace());
  const modal = document.createElement('section');
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  document.body.appendChild(modal);
  try {
    const blocked = new KeyboardEvent('keydown', { key: 'k', ...modifier, bubbles: true, cancelable: true });
    await act(async () => document.dispatchEvent(blocked));
    expect(blocked.defaultPrevented).toBe(true);
    expect(container.querySelector('.cc-global-search')).toBeNull();
  } finally {
    modal.remove();
  }
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'k', ...modifier, bubbles: true, cancelable: true,
  })));
  expect(container.querySelector('.cc-global-search')).not.toBeNull();
});

test('restores a draft when returning from SkillHub after the workspace remounts', async () => {
  await act(async () => {
    renderWorkspace();
    await Promise.resolve();
  });
  await selectTestConversation();

  const textarea = container.querySelector('textarea[aria-label="消息草稿"]');
  await act(async () => {
    textarea.value = 'draft survives SkillHub navigation';
    Simulate.change(textarea, { target: { value: textarea.value } });
  });

  await openLibraryTab('skills');
  expect(container.querySelector('[data-testid="skillhub-view"]')).not.toBeNull();

  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => {
    renderWorkspace();
    await Promise.resolve();
  });
  await selectTestConversation();

  expect(container.querySelector('textarea[aria-label="消息草稿"]').value)
    .toBe('draft survives SkillHub navigation');
});

test('restores a new-task draft when returning from SkillHub before a session exists', async () => {
  await act(async () => {
    renderWorkspace();
    await Promise.resolve();
  });

  const textarea = container.querySelector('textarea[aria-label="新任务草稿"]');
  expect(textarea).not.toBeNull();
  await act(async () => {
    textarea.value = 'new task draft survives SkillHub navigation';
    Simulate.change(textarea, { target: { value: textarea.value } });
  });

  expect(JSON.parse(sessionStorage.getItem('catsco_composer_drafts:v1:1')))
    .toMatchObject({
      inputDrafts: [['new-task', 'new task draft survives SkillHub navigation']],
    });

  await openLibraryTab('skills');
  expect(container.querySelector('[data-testid="skillhub-view"]')).not.toBeNull();

  await act(async () => {
    Simulate.click([...container.querySelectorAll('button')]
      .find((button) => button.textContent === '选择 Agent 返回新任务'));
    await Promise.resolve();
  });

  expect(container.querySelector('textarea[aria-label="新任务草稿"]').value)
    .toBe('new task draft survives SkillHub navigation');

  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => {
    renderWorkspace();
    await Promise.resolve();
  });

  expect(container.querySelector('textarea[aria-label="新任务草稿"]').value)
    .toBe('new task draft survives SkillHub navigation');
});

async function openUnboundApplication() {
  await act(async () => { renderWorkspace(); await Promise.resolve(); });
  await act(async () => {
    [...container.querySelectorAll('button')].find(b => b.textContent === '选择 Agent 返回新任务').click();
  });
  await act(async () => {
    [...container.querySelectorAll('button')].find(b => b.textContent === '打开新任务应用').click();
  });
}

async function startAnnotation() {
  await act(async () => {
    [...container.querySelectorAll('button')].find(b => b.textContent === '新建任务并标注').click();
    await Promise.resolve();
  });
}

test('creates a real task only on annotation intent, carries drafts and sends no placeholder', async () => {
  await openUnboundApplication();
  expect(api.createGroup).not.toHaveBeenCalled();
  const store = mocks.emptyProps.composerDraftStore;
  const textarea = container.querySelector('[aria-label="新任务草稿"]');
  await act(async () => {
    Simulate.change(textarea, { target: { value: 'unsent instructions' } });
    writeComposerAttachmentDraft(store, 'new-task', [{ name: 'draft.pdf', type: 'file' }]);
  });
  await startAnnotation();
  expect(api.createGroup).toHaveBeenCalledTimes(1);
  expect(api.createGroup).toHaveBeenCalledWith('unsent instructions', [7], { kind: 'agent_task' });
  expect(mocks.messageProps.topic).toBe('grp_901');
  expect(mocks.messageProps.cloudArtifactsRequest).toMatchObject({
    topicId: 'grp_901', agentUid: 7, startAnnotation: true, app: { id: 'board' },
  });
  expect(readComposerInputDraft(store, 'grp_901')).toBe('unsent instructions');
  expect(readComposerAttachmentDraft(store, 'grp_901')).toEqual([{ name: 'draft.pdf', type: 'file' }]);
  expect(readComposerInputDraft(store, 'new-task')).toBe('');
  expect(api.sendMessage).not.toHaveBeenCalled();
  expect(api.openAgent).not.toHaveBeenCalled();
});

test('normal send owns the same transition as new-task annotation', async () => {
  await openUnboundApplication();
  const lease = mocks.emptyProps.onAcquireTaskTransition();
  await startAnnotation();
  expect(api.createGroup).not.toHaveBeenCalled();
  expect(mocks.annotationError.message).toContain('正在创建任务或发送消息');
  lease.release();
  await startAnnotation();
  expect(api.createGroup).toHaveBeenCalledTimes(1);
});

test('switching topics while creation is pending cannot activate the old annotation task', async () => {
  await openUnboundApplication();
  let finish;
  api.createGroup.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  await startAnnotation();
  await selectTestConversation();
  await act(async () => {
    finish({ group: { id: 902 }, topic: 'grp_902' });
    await Promise.resolve();
  });
  expect(mocks.messageProps.topic).toBe('p2p_1_2');
  expect(api.sendMessage).not.toHaveBeenCalled();
});

test('task creation failure keeps the application and permits retry', async () => {
  await openUnboundApplication();
  api.createGroup.mockRejectedValueOnce(new Error('offline'));
  await startAnnotation();
  expect(mocks.annotationError.message).toBe('offline');
  expect(container.querySelector('[aria-label="新任务草稿"]')).not.toBeNull();
  await startAnnotation();
  expect(api.createGroup).toHaveBeenCalledTimes(2);
  expect(mocks.messageProps.topic).toBe('grp_901');
});

test('clears one-shot apps deep-link query params when switching from Applications to a conversation', async () => {
  try {
    window.history.replaceState(null, '', '/?app_review=yunzhun-console');
    await act(async () => renderWorkspace({ pathname: '/', search: '?app_review=yunzhun-console', hash: '' }));
    expect(container.querySelector('[data-testid="apps-view"]')).not.toBeNull();

    await selectTestConversation();

    expect(window.location.search).toBe('');
    expect(window.history.state?.ccView).toMatchObject({ view: 'chats' });
    expect(mocks.messageProps.topic).toBe('p2p_1_2');
  } finally {
    window.history.replaceState(null, '', '/');
  }
});

function LiveLocationWorkspace() {
  const [loc, setLoc] = React.useState(() => ({
    pathname: window.location.pathname,
    search: window.location.search,
    hash: window.location.hash,
  }));
  React.useLayoutEffect(() => {
    const sync = () => setLoc({
      pathname: window.location.pathname,
      search: window.location.search,
      hash: window.location.hash,
    });
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  return <TinodeWeb location={loc} />;
}

test('retires year-review workspace entries, strips stale ?open=year-review via replaceState, and keeps new-user onboarding unblocked', async () => {
  setCachedUser('2026-12-31T00:00:00Z');
  window.history.replaceState(null, '', '/?open=year-review&source=mail#keep');
  const replaceSpy = vi.spyOn(window.history, 'replaceState');
  const pushSpy = vi.spyOn(window.history, 'pushState');
  try {
    await act(async () => {
      root.render(<LiveLocationWorkspace />);
    });

    await vi.waitFor(() => {
      expect(window.location.search).toBe('?source=mail');
      expect(window.location.hash).toBe('#keep');
      expect(document.querySelector('#workspace-onboarding-title')).not.toBeNull();
    });
    expect(replaceSpy).toHaveBeenCalled();
    expect(pushSpy).not.toHaveBeenCalled();
    expect(api.getYearReview).not.toHaveBeenCalled();
    expect(document.querySelector('#year-review-dialog')).toBeNull();
    expect(container.querySelector('.cc-yr-empty-banner')).toBeNull();

    const profileTrigger = container.querySelector('[aria-label="cats，打开个人菜单"]');
    expect(profileTrigger).not.toBeNull();
    await act(async () => {
      profileTrigger.click();
    });
    const menuTexts = [...document.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent.trim());
    expect(menuTexts).toContain('设置与资料');
    expect(menuTexts.some((text) => text.includes('年度总结'))).toBe(false);

    const settingsItem = [...document.querySelectorAll('[role="menuitem"]')]
      .find((el) => el.textContent.trim() === '设置与资料');
    await act(async () => {
      settingsItem.click();
    });
    const profileDialog = document.querySelector('#profile-editor-title')?.closest('[role="dialog"]') || document.body;
    expect(profileDialog.textContent).not.toContain('年度总结');
    expect(profileDialog.textContent).not.toContain('年度档案');
  } finally {
    replaceSpy.mockRestore();
    pushSpy.mockRestore();
    window.history.replaceState(null, '', '/');
  }
});

test('strips only open=year-review when duplicate open query params coexist initially or arrive via popstate', async () => {
  window.history.replaceState(null, '', '/?open=year-review&open=download&src=mail#keep');
  try {
    await act(async () => {
      root.render(<LiveLocationWorkspace />);
    });

    await vi.waitFor(() => {
      expect(window.location.search).toBe('?open=download&src=mail');
      expect(window.location.hash).toBe('#keep');
      expect(container.querySelector('[data-testid="desktop-connect-modal"]')?.dataset.mode).toBe('download');
    });
    expect(api.getYearReview).not.toHaveBeenCalled();

    await act(async () => {
      container.querySelector('[data-testid="desktop-connect-modal"] button').click();
    });

    await act(async () => {
      window.history.pushState(null, '', '/?open=download&open=year-review&src=chat#anchor');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });

    await vi.waitFor(() => {
      expect(window.location.search).toBe('?open=download&src=chat');
      expect(window.location.hash).toBe('#anchor');
    });
    expect(api.getYearReview).not.toHaveBeenCalled();
  } finally {
    window.history.replaceState(null, '', '/');
  }
});
