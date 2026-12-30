import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';

vi.mock('../api', () => ({
  api: {
    createBot: vi.fn(),
    createCloudWorker: vi.fn(),
    getAgents: vi.fn(),
    getCloudWorkerMeta: vi.fn(),
    getCloudWorkers: vi.fn(),
    getCloudArtifacts: vi.fn(),
    getPendingRequests: vi.fn(),
    getBotFriends: vi.fn(),
    getAgentChannelBindings: vi.fn(),
    getAgentPrompt: vi.fn(),
    getBotDefinitionPrompt: vi.fn(),
    getSkillSummarySetting: vi.fn(),
    setSkillSummarySetting: vi.fn(),
    getBotDefinitionSkills: vi.fn(),
    getBotInviteCode: vi.fn(),
    getFriends: vi.fn(),
    getLocalSkills: vi.fn(),
    getMyBots: vi.fn(),
    generateBotInviteCode: vi.fn(),
    updateCloudWorker: vi.fn(),
    getCloudWorkerOperation: vi.fn(),
    resetCloudWorker: vi.fn(),
    rollbackCloudWorker: vi.fn(),
    getSkillHubSkill: vi.fn(),
    searchSkillHubSkills: vi.fn(),
    shareLocalSkill: vi.fn(),
    setBotSkillsVisibility: vi.fn(),
    setBotVisibility: vi.fn(),
    updateBot: vi.fn(),
    updateBotDefinitionSkills: vi.fn(),
    updateBotDefinitionPrompt: vi.fn(),
    uploadFile: vi.fn(),
    removeFriend: vi.fn(),
    deleteBot: vi.fn(),
  },
  getWebSocketURL: vi.fn(() => 'wss://app.catsco.cc/v0/channels'),
  resolveMediaURL: vi.fn((url) => url),
}));

import { api } from '../api';
import { FeedbackProvider } from '../components/feedback-system';
import AgentStoreModal, {
  cloudWorkerActionMayStillRun,
  cloudWorkerActionMessage,
  cloudWorkerActionReachedTarget,
  waitForCloudWorkerVersion,
} from './agent-store-modal';

describe('AgentStoreModal', () => {
  let container;
  let root;

  const expandSkills = async () => {
    const trigger = container.querySelector('[aria-label="配置助手技能"]');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('.cc-agent-skill-tabs')).toBeNull();
    await act(async () => Simulate.click(trigger));
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
  };

  const selectManagedHosting = async () => {
    await act(async () => {
      Simulate.click(container.querySelector('.v3-custom-model-select-trigger[aria-label="部署方式"]'));
    });
    const managedOption = Array.from(document.body.querySelectorAll('.v3-custom-model-select-option'))
      .find((option) => option.getAttribute('aria-label') === '云托管');
    expect(managedOption.disabled).toBe(false);
    await act(async () => {
      Simulate.click(managedOption);
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  beforeEach(() => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
    window.dispatchEvent(new Event('cc:auth-changed'));
    api.createBot.mockReset().mockResolvedValue({ uid: 91 });
    api.createCloudWorker.mockReset().mockResolvedValue({ uid: 92, tenant_name: 'tenant-new' });
    api.getAgents.mockReset().mockResolvedValue({ agents: [] });
    api.getCloudWorkerMeta.mockReset().mockResolvedValue({ images: [] });
    api.getCloudWorkers.mockReset().mockResolvedValue({
      quota: { enabled: true, total: 3, used: 1, remaining: 2 },
      workers: [],
    });
    api.getCloudArtifacts.mockReset().mockResolvedValue({ artifacts: [] });
    api.getPendingRequests.mockReset().mockResolvedValue({ requests: [] });
    api.getBotFriends.mockReset().mockResolvedValue({ friends: [] });
    api.getAgentChannelBindings.mockReset().mockResolvedValue({ bindings: [] });
    api.getAgentPrompt.mockReset().mockResolvedValue({
      application: {
        status: 'applied',
        desired_revision: 2,
        applied_revision: 2,
        applied_at: '2026-08-13T08:00:00Z',
      },
    });
    api.getBotDefinitionPrompt.mockReset().mockResolvedValue({
      configured: true,
      revision: 2,
      definition: { prompt: { selected: 'default' } },
      runtime: { appliedRevision: 2, lastAttemptRevision: 2, appliedAt: '2026-08-13T08:00:00Z' },
    });
    api.getSkillSummarySetting.mockReset().mockResolvedValue({ enabled: false, legacy: false, revision: 'off' });
    api.setSkillSummarySetting.mockReset();
    api.getBotDefinitionSkills.mockReset().mockResolvedValue({ revision: 0, skills: [] });
    api.getBotInviteCode.mockReset().mockResolvedValue({});
    api.getFriends.mockReset().mockResolvedValue({ friends: [] });
    api.removeFriend.mockReset().mockResolvedValue({});
    api.deleteBot.mockReset().mockResolvedValue({});
    api.getLocalSkills.mockReset().mockResolvedValue({ skills: [] });
    api.getMyBots.mockReset().mockResolvedValue({ bots: [] });
    api.generateBotInviteCode.mockReset().mockResolvedValue({ code: 'NEWCODE12345' });
    api.updateCloudWorker.mockReset().mockResolvedValue({});
    api.getCloudWorkerOperation.mockReset();
    api.resetCloudWorker.mockReset().mockResolvedValue({});
    api.rollbackCloudWorker.mockReset().mockResolvedValue({});
    api.getSkillHubSkill.mockReset().mockResolvedValue({});
    api.searchSkillHubSkills.mockReset().mockResolvedValue({ skills: [] });
    api.shareLocalSkill.mockReset();
    api.setBotSkillsVisibility.mockReset().mockResolvedValue({ skills_visibility: 'owner' });
    api.setBotVisibility.mockReset().mockResolvedValue({ visibility: 'public' });
    api.updateBot.mockReset().mockResolvedValue({ status: 'updated' });
    api.updateBotDefinitionSkills.mockReset().mockResolvedValue({ revision: 1, skills: [] });
    api.updateBotDefinitionPrompt.mockReset().mockResolvedValue({
      configured: true,
      revision: 3,
      definition: { prompt: { selected: 'custom', customSystemPrompt: 'Be precise.' } },
      runtime: { appliedRevision: 2, lastAttemptRevision: 2 },
    });
    api.uploadFile.mockReset().mockResolvedValue({ url: '/uploads/avatar.png' });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await act(async () => {
      root.unmount();
    });
    document.body.querySelectorAll('.cc-agent-skill-picker-overlay').forEach((node) => node.remove());
    document.body.querySelectorAll('.cc-agent-skill-detail-overlay').forEach((node) => node.remove());
    document.body.querySelectorAll('.cc-agent-prompt-editor-overlay').forEach((node) => node.remove());
    container.remove();
  });

  test('renders owners without waiting for friends and avoids a false empty state after partial failure', async () => {
    let fail;
    api.getMyBots.mockResolvedValue({ bots: [{ uid: 47, display_name: '已创建助手', relation: 'owner' }] });
    api.getFriends.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    await act(async () => root.render(<AgentStoreModal onClose={vi.fn()} user={{ uid: 7 }} />));
    expect(container.textContent).toContain('已创建助手');
    await act(async () => fail(new Error('offline')));
    expect(container.textContent).toContain('部分助手列表读取失败');
    expect(container.textContent).not.toContain('还没有 AI 助手');
  });

  test('restores an interrupted creation draft and clears it after success', async () => {
    const mount = async () => {
      await act(async () => root.render(<AgentStoreModal onClose={vi.fn()} user={{ uid: 7 }} />));
      await act(async () => Simulate.click(container.querySelector('[aria-label="创建新助手"]')));
    };
    const name = () => container.querySelector('.cc-agent-basic-card input');
    await mount();
    await act(async () => Simulate.change(name(), { target: { value: '新草稿' } }));
    await act(async () => Simulate.click(container.querySelector('.cc-dialog-close')));
    await act(async () => root.render(null));
    await mount();
    expect(name().value).toBe('新草稿');
    await act(async () => Simulate.submit(container.querySelector('.cc-agent-create-form')));
    await act(async () => root.render(null));
    await mount();
    expect(name().value).toBe('');
  });

  test('retains cloud provisioning across reopening and does not submit twice', async () => {
    let finish;
    api.getMyBots.mockResolvedValue({ bots: [] });
    api.createCloudWorker.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const mount = async () => {
      await act(async () => root.render(<AgentStoreModal onClose={vi.fn()} user={{ uid: 7 }} />));
      await act(async () => Simulate.click(container.querySelector('[aria-label="创建新助手"]')));
      await selectManagedHosting();
    };
    await mount();
    await act(async () => Simulate.change(container.querySelector('.cc-cloud-create-card input'), { target: { value: '待创建' } }));
    await act(async () => Simulate.click(container.querySelector('.cc-cloud-create-submit')));
    await act(async () => root.render(null));
    await mount();
    expect(container.querySelector('.cc-cloud-create-submit').disabled).toBe(true);
    expect(container.querySelector('.cc-cloud-create-card input').value).toBe('待创建');
    await act(async () => Simulate.click(container.querySelector('.cc-cloud-create-submit')));
    expect(api.createCloudWorker).toHaveBeenCalledTimes(1);
    await act(async () => finish({ uid: 92, tenant_name: 'new' }));
    expect(container.querySelector('.cc-cloud-create-card input').value).toBe('');
  });

  test('includes friend assistants, deduplicates owners, filters relations and limits management actions', async () => {
    const owned = { id: 42, uid: 42, display_name: 'Owner assistant', relation: 'owner', is_owner: true };
    const friend = { id: 51, uid: 51, display_name: 'Friend assistant', username: 'friend-ai', relation: 'friend', is_bot: true, is_online: true, description: 'Research helper', tenant_name: 'not-my-worker' };
    api.getMyBots.mockResolvedValue({ bots: [owned, friend] });
    api.getAgents.mockResolvedValue({ agents: [{ ...owned, relation: 'friend', is_owner: false }, friend] });
    api.getFriends.mockResolvedValue({ friends: [
      { ...friend, id: '51' }, { uid: 52, display_name: 'Fallback assistant', account_type: 'bot' },
      { uid: 53, display_name: 'Human friend', account_type: 'user' },
    ] });
    const onOpenAgentChat = vi.fn();
    await act(async () => {
      root.render(<FeedbackProvider><AgentStoreModal onClose={vi.fn()} onOpenAgentChat={onOpenAgentChat} user={{ uid: 7 }} /></FeedbackProvider>);
    });
    expect(container.querySelector('.cc-agent-manage-form')).toBeNull();
    expect(container.querySelectorAll('.v3-agent-card')).toHaveLength(3);
    expect(container.textContent).not.toContain('Human friend');
    expect([...container.querySelectorAll('.cc-agent-roster-filters > button')].map(el => el.textContent)).toEqual(['全部3', '我创建的1', '已添加的2']);
    expect(api.getBotInviteCode.mock.calls).toEqual([[42]]);
    const filters = container.querySelectorAll('.cc-agent-roster-filters > button');
    await act(async () => Simulate.click(filters[2]));
    expect(container.querySelectorAll('.v3-agent-card')).toHaveLength(2);
    expect(container.querySelector('.cc-agent-card-invite-row')).toBeNull();
    expect(container.querySelector('.cc-agent-card-manage')).toBeNull();
    expect(container.querySelector('.cc-agent-card-delete')).toBeNull();
    const friendCard = [...container.querySelectorAll('.v3-agent-card')].find(el => el.textContent.includes('Friend assistant'));
    await act(async () => Simulate.click([...friendCard.querySelectorAll('button')].find(el => el.textContent === '发起对话')));
    expect(onOpenAgentChat).toHaveBeenCalledWith(expect.objectContaining({ uid: 51 }));
    await act(async () => Simulate.click([...friendCard.querySelectorAll('button')].find(el => el.textContent === '查看资料')));
    expect(friendCard.querySelector('.cc-agent-friend-details').textContent).toContain('Research helper');
    await act(async () => Simulate.click(filters[1]));
    expect(container.querySelectorAll('.v3-agent-card')).toHaveLength(1);
    expect(container.querySelector('.cc-agent-card-manage')).not.toBeNull();
    expect(api.updateBot).not.toHaveBeenCalled();
  });

  test('removing a friend requires confirmation and never deletes the assistant account', async () => {
    api.getMyBots.mockResolvedValue({ bots: [{ uid: 51, display_name: 'Friend assistant', relation: 'friend' }] });
    await act(async () => root.render(<FeedbackProvider><AgentStoreModal onClose={vi.fn()} user={{ uid: 7 }} /></FeedbackProvider>));
    const more = container.querySelector('[aria-label="Friend assistant 更多操作"]');
    await act(async () => Simulate.click(more));
    await act(async () => document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    expect(more.getAttribute('aria-expanded')).toBe('false');
    await act(async () => Simulate.click(more));
    await act(async () => Simulate.click(container.querySelector('.cc-agent-friend-more-popup button')));
    expect(api.removeFriend).not.toHaveBeenCalled();
    expect(document.querySelector('.cc-confirm-overlay').textContent).toContain('解除好友关系');
    api.getMyBots.mockResolvedValue({ bots: [] });
    const confirm = [...document.querySelectorAll('.cc-confirm-overlay button')].find(el => el.textContent.trim() === '移除');
    await act(async () => Simulate.click(confirm));
    expect(api.removeFriend).toHaveBeenCalledWith(51);
    expect(api.deleteBot).not.toHaveBeenCalled();
    expect(container.querySelectorAll('.v3-agent-card')).toHaveLength(0);
  });

  async function renderOwnedManagement(props = {}) {
    api.getMyBots.mockResolvedValue({ bots: [{
      id: 42, uid: 42, display_name: 'Dev Agent', relation: 'owner',
      is_owner: true, visibility: 'public', description: 'Original',
    }] });
    await act(async () => {
      root.render(<FeedbackProvider><AgentStoreModal initialAgentId={42} onClose={vi.fn()} user={{ uid: 7 }} {...props} /></FeedbackProvider>);
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  test('tracks draft changes, prevents duplicate saves, and keeps the saved section open', async () => {
    await renderOwnedManagement();
    const form = container.querySelector('.cc-agent-manage-form');
    const save = form.querySelector('[type="submit"]');
    expect(save.disabled).toBe(true);
    await act(async () => Simulate.change(form.querySelector('.cc-agent-manage-description'), {
      target: { value: 'Revised description' },
    }));
    expect(save.disabled).toBe(false);
    expect(form.textContent).toContain('有未保存的修改');
    let resolveSave;
    api.updateBot.mockImplementation(() => new Promise(resolve => { resolveSave = resolve; }));
    await act(async () => { Simulate.submit(form); Simulate.submit(form); });
    expect(api.updateBot).toHaveBeenCalledTimes(1);
    expect(form.querySelector('fieldset').disabled).toBe(true);
    expect(save.disabled).toBe(true);
    await act(async () => { resolveSave({}); await Promise.resolve(); await Promise.resolve(); });
    expect(container.querySelector('.cc-agent-manage-form')).toBe(form);
    expect(form.querySelector('.cc-agent-manage-save-status').textContent).toBe('已保存');
    expect(save.disabled).toBe(true);
    expect(form.querySelector('fieldset').disabled).toBe(false);

    await act(async () => Simulate.change(form.querySelector('.cc-agent-manage-description'), {
      target: { value: 'Keep on failure' },
    }));
    api.updateBot.mockRejectedValueOnce(new Error('保存失败，请重试'));
    await act(async () => { Simulate.submit(form); await Promise.resolve(); });
    expect(form.querySelector('.cc-agent-manage-description').value).toBe('Keep on failure');
    expect(save.disabled).toBe(false);
    expect(container.textContent).toContain('保存失败，请重试');
  });

  test.each(['back', 'close', 'escape', 'outside', 'skills', 'artifacts'])('protects unsaved changes when leaving via %s', async (route) => {
    const onClose = vi.fn();
    const onOpenSkillHub = vi.fn();
    const onOpenCloudArtifacts = vi.fn();
    await renderOwnedManagement({ onClose, onOpenSkillHub, onOpenCloudArtifacts });
    await act(async () => Simulate.change(container.querySelector('.cc-agent-manage-description'), {
      target: { value: 'Unsaved draft' },
    }));
    if (route === 'skills' || route === 'artifacts') {
      const label = route === 'skills' ? '行为与能力' : '使用与协作';
      await act(async () => Simulate.click(Array.from(container.querySelectorAll('.cc-agent-manage-section-trigger'))
        .find(button => button.textContent.includes(label))));
    }
    const leave = () => {
      if (route === 'escape') document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      else if (route === 'outside') Simulate.click(container.querySelector('.oc-modal-overlay'));
      else if (route === 'back') Simulate.click(container.querySelector('[aria-label="返回助手列表"]'));
      else if (route === 'close') Simulate.click(container.querySelector('.cc-dialog-close'));
      else Simulate.click(Array.from(container.querySelectorAll('button')).find(button => button.textContent.includes(route === 'skills' ? '前往 SkillHub' : '管理成果')));
    };
    await act(async () => leave());
    let confirmation = document.body.querySelector('[role="alertdialog"]');
    expect(confirmation.textContent).toContain('放弃未保存的修改');
    await act(async () => Simulate.click(Array.from(confirmation.querySelectorAll('button')).find(button => button.textContent === '继续编辑')));
    expect(document.body.querySelector('[role="alertdialog"]')).toBeNull();
    expect(container.querySelector('.cc-agent-manage-save-status').textContent).toBe('有未保存的修改');
    expect(onClose).not.toHaveBeenCalled();
    expect(onOpenSkillHub).not.toHaveBeenCalled();
    expect(onOpenCloudArtifacts).not.toHaveBeenCalled();
    await act(async () => leave());
    confirmation = document.body.querySelector('[role="alertdialog"]');
    await act(async () => Simulate.click(Array.from(confirmation.querySelectorAll('button')).find(button => button.textContent === '放弃修改')));
    if (route === 'back') expect(container.querySelector('.cc-agent-manage-form')).toBeNull();
    else if (route === 'skills') expect(onOpenSkillHub).toHaveBeenCalledTimes(1);
    else if (route === 'artifacts') expect(onOpenCloudArtifacts).toHaveBeenCalledTimes(1);
    else expect(onClose).toHaveBeenCalledTimes(1);
    expect(api.updateBot).not.toHaveBeenCalled();
  });

  test('retains failed visibility feedback when the manager closes during the update', async () => {
    const openAccess = async () => {
      await renderOwnedManagement();
      const trigger = [...container.querySelectorAll('.cc-agent-manage-section-trigger')].find(button => button.textContent.includes('使用与协作'));
      await act(async () => Simulate.click(trigger));
    };
    let fail;
    api.setBotVisibility.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
    await openAccess();
    await act(async () => Simulate.click(container.querySelector('[aria-label="允许被搜索"]')));
    await act(async () => root.render(null));
    await act(async () => fail(new Error('503')));
    await openAccess();
    expect(container.textContent).toContain('助手仍可被找到');
    expect(container.querySelector('[aria-label="允许被搜索"]').getAttribute('aria-checked')).toBe('true');
  });

  test('updates visibility immediately without marking the form dirty', async () => {
    await renderOwnedManagement();
    const trigger = Array.from(container.querySelectorAll('.cc-agent-manage-section-trigger'))
      .find(button => button.textContent.includes('使用与协作'));
    await act(async () => Simulate.click(trigger));
    let resolveVisibility;
    api.setBotVisibility.mockImplementation(() => new Promise(resolve => { resolveVisibility = resolve; }));
    const privateButton = container.querySelector('[role="switch"][aria-label="允许被搜索"]');
    expect(privateButton.getAttribute('aria-checked')).toBe('true');
    await act(async () => { Simulate.click(privateButton); Simulate.click(privateButton); });
    expect(api.setBotVisibility).toHaveBeenCalledTimes(1);
    expect(privateButton.disabled).toBe(true);
    expect(container.textContent).toContain('正在更新…');
    await act(async () => { resolveVisibility({ visibility: 'private' }); await Promise.resolve(); });
    expect(container.textContent).toContain('已更新');
    expect(privateButton.getAttribute('aria-checked')).toBe('false');
    expect(api.setBotVisibility).toHaveBeenCalledWith(42, 'private');
    expect(container.querySelector('.cc-agent-manage-form [type="submit"]').disabled).toBe(true);
    expect(api.updateBot).not.toHaveBeenCalled();
  });

  test('keeps the action lock only for errors that may hide an accepted operation', () => {
    expect(cloudWorkerActionMayStillRun({ code: 'NETWORK_ERROR' })).toBe(true);
    expect(cloudWorkerActionMayStillRun({ code: 'REQUEST_TIMEOUT' })).toBe(true);
    expect(cloudWorkerActionMayStillRun({ code: 'CLOUD_OPERATION_INVALID_RESPONSE' })).toBe(true);
    expect(cloudWorkerActionMayStillRun({ status: 504 })).toBe(true);
    expect(cloudWorkerActionMayStillRun({ status: 502, data: {} })).toBe(true);
    expect(cloudWorkerActionMayStillRun({
      status: 404,
      data: { error: 'cloud worker operation not found' },
    })).toBe(true);
    expect(cloudWorkerActionMayStillRun({
      status: 404,
      data: { error: 'cloud worker not found' },
    })).toBe(false);
    expect(cloudWorkerActionMayStillRun({ status: 503, data: {} })).toBe(false);
    expect(cloudWorkerActionMayStillRun({
      status: 502,
      data: { code: 'cloud_worker_update_failed' },
    })).toBe(false);
    expect(cloudWorkerActionMessage({ status: 504 }, '更新'))
      .toContain('不要重复提交');
  });

  test('confirms completion from application version only', () => {
    const action = {
      target_version: 'v1.5.5',
      previous_version: '1.5.4',
    };
    expect(cloudWorkerActionReachedTarget(action, { app_version: '1.5.5', cloud_version: '1.5.4' }))
      .toBe(true);
    // A matching base-image version is not evidence that the application
    // release finished installing.
    expect(cloudWorkerActionReachedTarget(action, { app_version: '', cloud_version: '1.5.5' }))
      .toBe(false);
    expect(cloudWorkerActionReachedTarget(action, { app_version: '1.5.4', cloud_version: '1.5.5' }))
      .toBe(false);
  });

  test('waits for the roster to observe the target application version', async () => {
    const action = {
      target_version: '1.5.5',
      previous_version: '1.5.4',
    };
    api.getCloudWorkers
      .mockResolvedValueOnce({ workers: [{ tenant_name: 'tenant-a', app_version: '1.5.4' }] })
      .mockResolvedValueOnce({ workers: [{ tenant_name: 'tenant-a', app_version: '1.5.5' }] });

    await expect(waitForCloudWorkerVersion('tenant-a', action, {
      timeoutMs: 200,
      intervalMs: 1,
    })).resolves.toBe(true);
    expect(api.getCloudWorkers).toHaveBeenCalledTimes(2);
  });

  test('reports a version-confirmation timeout when the roster never switches', async () => {
    const action = {
      target_version: '1.5.5',
      previous_version: '1.5.4',
    };
    api.getCloudWorkers.mockResolvedValue({
      workers: [{ tenant_name: 'tenant-a', app_version: '1.5.4' }],
    });

    await expect(waitForCloudWorkerVersion('tenant-a', action, {
      timeoutMs: 5,
      intervalMs: 1,
    })).rejects.toMatchObject({ code: 'CLOUD_VERSION_CONFIRM_TIMEOUT' });
  });

  test('allows creating an assistant without a usage description', async () => {
    await act(async () => {
      root.render(React.createElement(AgentStoreModal, {
        onClose: vi.fn(),
        user: { uid: 7 },
      }));
      await Promise.resolve();
    });

    const createTab = Array.from(container.querySelectorAll('button'))
      .find((button) => button.getAttribute('aria-label') === '创建新助手' || button.textContent.includes('创建新助手'));

    expect(container.querySelector('.cc-agent-manager-title .lucide-assistant-badge')).not.toBeNull();
    expect(container.querySelector('.cc-agent-manager-title .lucide-zap')).toBeNull();

    await act(async () => {
      Simulate.click(createTab);
    });

    const form = container.querySelector('.cc-agent-create-form');
    const nameInput = form.querySelector('input[type="text"]');
    const description = form.querySelector('textarea');
    const submit = form.querySelector('button[type="submit"]');
    const roleSelect = form.querySelector('.v3-custom-model-select-trigger[aria-label="定位模板"]');

    expect(description.required).toBe(false);
    expect(submit.disabled).toBe(true);
    expect(submit.textContent).toBe('创建助手');
    expect(container.querySelector('[aria-label="配置助手技能"]').getAttribute('aria-expanded')).toBe('false');
    expect(form.querySelector('.cc-agent-skill-tabs')).toBeNull();
    expect(roleSelect).not.toBeNull();
    expect(roleSelect.closest('.cc-agent-role-select')).not.toBeNull();
    expect(roleSelect.querySelector('.v3-custom-model-select-chevron')).not.toBeNull();

    await act(async () => {
      Simulate.click(roleSelect);
    });

    const roleOptions = Array.from(document.body.querySelectorAll('.v3-custom-model-select-option'));
    expect(roleOptions.map((option) => option.textContent)).toEqual([
      '代码审查',
      '问题排查',
      '写作',
      '研究',
      '通用',
    ]);

    await act(async () => {
      Simulate.click(roleOptions[2]);
    });
    expect(roleSelect.dataset.value).toBe('writing');
    expect(roleSelect.textContent).toContain('写作');

    await act(async () => {
      Simulate.change(nameInput, { target: { value: '测试助手' } });
    });
    expect(submit.disabled).toBe(false);

    await act(async () => {
      Simulate.submit(form);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.createBot).toHaveBeenCalledWith(
      expect.objectContaining({ display_name: '测试助手', role: 'writing', description: '' }),
    );
  });

  test('recommends a SkillHub ability when the assistant role changes', async () => {
    api.getSkillHubSkill.mockResolvedValue({
      skill: {
        id: 'pdf-author-editor',
        name: 'PDF Author Editor',
        description: 'Detailed PDF authoring parameters.',
        author: 'CatsCo',
        latest_version: '1.0.0',
        content_hash: 'b'.repeat(64),
      },
    });
    api.searchSkillHubSkills.mockImplementation(async (query) => (
      query === 'writing'
        ? {
          skills: [{
            id: 'pdf-author-editor',
            name: 'PDF Author Editor',
            description: 'Create and edit structured PDF documents.',
            author: 'CatsCo',
            latest_version: '1.0.0',
            content_hash: 'b'.repeat(64),
          }, {
            id: 'structured-document-editor',
            name: 'Structured Document Editor',
            description: 'Edit long documents and writing projects.',
            author: 'CatsCo',
            latest_version: '1.1.0',
            content_hash: 'c'.repeat(64),
          }, {
            id: 'writing-workflow',
            name: 'Writing Workflow',
            description: 'A workflow for professional writing.',
            author: 'CatsCo',
            latest_version: '2.0.0',
            content_hash: 'd'.repeat(64),
          }],
        }
        : { skills: [] }
    ));

    await act(async () => {
      root.render(React.createElement(AgentStoreModal, {
        onClose: vi.fn(),
        user: { uid: 7 },
      }));
      await Promise.resolve();
    });

    await act(async () => {
      Simulate.click(Array.from(container.querySelectorAll('button'))
        .find((button) => button.getAttribute('aria-label') === '创建新助手' || button.textContent.includes('创建新助手')));
      await Promise.resolve();
    });

    const roleSelect = container.querySelector('.cc-agent-role-select .v3-custom-model-select-trigger');
    await act(async () => {
      Simulate.click(roleSelect);
    });
    const roleOptions = Array.from(document.body.querySelectorAll('.v3-custom-model-select-option'));
    await act(async () => {
      Simulate.click(roleOptions[2]);
      await Promise.resolve();
      await Promise.resolve();
    });

    await expandSkills();
    const skillTabs = Array.from(container.querySelectorAll('.cc-agent-skill-tabs [role="tab"]'));
    expect(skillTabs.map((button) => button.textContent)).toEqual(['已选0', '可用3']);
    expect(skillTabs[0].getAttribute('aria-selected')).toBe('false');
    expect(skillTabs[1].getAttribute('aria-selected')).toBe('true');
    await act(async () => {
      Simulate.keyDown(skillTabs[1], { key: 'ArrowLeft' });
    });
    expect(skillTabs[0].getAttribute('aria-selected')).toBe('true');
    expect(skillTabs[1].getAttribute('aria-selected')).toBe('false');
    await act(async () => {
      Simulate.click(skillTabs[1]);
    });

    const recommendation = container.querySelector('.cc-agent-available-group .cc-agent-selected-skills');
    expect(recommendation.querySelectorAll('.cc-agent-selected-skill')).toHaveLength(3);
    expect(recommendation?.textContent).toContain('PDF Author Editor');
    expect(recommendation.querySelectorAll('.cc-agent-skill-recommended-badge')).toHaveLength(3);
    expect(recommendation.querySelector('.cc-agent-selected-skill-icon')).not.toBeNull();
    expect(recommendation.querySelector('.cc-agent-selected-skill-copy strong')?.textContent)
      .toBe('PDF Author Editor');
    expect(recommendation.querySelector('.cc-agent-selected-skill-copy small')?.textContent)
      .toBe('CatsCo · v1.0.0');
    expect(container.querySelector('.cc-agent-add-skill')?.textContent).toContain('浏览全部 Skills');
    expect(api.searchSkillHubSkills).toHaveBeenCalledWith('writing');

    const addButton = recommendation.querySelector('.cc-agent-skill-row-action');
    expect(addButton.textContent).toBe('');
    expect(addButton.querySelector('.lucide-plus')).not.toBeNull();

    await act(async () => {
      Simulate.click(recommendation.querySelector('.cc-agent-skill-detail-trigger'));
      await Promise.resolve();
      await Promise.resolve();
    });
    const detailDialog = document.body.querySelector('.cc-agent-skill-detail-dialog');
    expect(detailDialog?.textContent).toContain('Detailed PDF authoring parameters.');
    expect(detailDialog?.textContent).toContain('pdf-author-editor');
    expect(detailDialog?.textContent).toContain('v1.0.0');
    expect(detailDialog?.textContent).not.toContain('内容哈希');
    expect(detailDialog?.textContent).not.toContain('b'.repeat(64));

    await act(async () => {
      Simulate.click(detailDialog.querySelector('.cc-dialog-close'));
    });
    expect(document.body.querySelector('.cc-agent-skill-detail-dialog')).toBeNull();

    await act(async () => {
      Simulate.click(addButton);
    });
    expect(container.querySelector('.cc-agent-available-group')?.textContent)
      .toContain('PDF Author Editor');
    expect(container.querySelector('.cc-agent-available-group')?.textContent)
      .toContain('Structured Document Editor');
    expect(addButton.querySelector('.lucide-check')).not.toBeNull();
    expect(skillTabs[0].textContent).toBe('已选1');
    await act(async () => {
      Simulate.click(skillTabs[0]);
    });
    expect(container.querySelector('.cc-agent-selected-group .cc-agent-selected-skill')?.textContent)
      .toContain('PDF Author Editor');
    expect(container.querySelector('.cc-agent-selected-group .cc-agent-skill-group-empty')).toBeNull();
  });

  test('shows personal and computer Skills in the available list', async () => {
    api.getLocalSkills.mockResolvedValue({
      skills: [{
        local_skill_id: 'mine-1',
        name: 'My Private Review',
        description: 'A review Skill created by the user.',
        source: 'user',
        skill_hub: {
          reference: {
            skillId: 'priv_mine1',
            version: 'sha256-private',
            contentHash: 'e'.repeat(64),
          },
        },
      }, {
        local_skill_id: 'computer-1',
        name: 'Computer Formatter',
        description: 'Installed on this computer.',
        source: 'system',
        skill_hub: {
          reference: {
            skillId: 'tools/computer-formatter',
            version: '1.0.0',
            contentHash: 'f'.repeat(64),
          },
        },
      }, {
        local_skill_id: 'draft-1',
        name: 'Local Draft Skill',
        description: 'Not synchronized yet.',
        source: 'user',
      }],
    });

    await act(async () => {
      root.render(React.createElement(AgentStoreModal, {
        onClose: vi.fn(),
        user: { uid: 7 },
      }));
      await Promise.resolve();
    });
    await act(async () => {
      Simulate.click(Array.from(container.querySelectorAll('button'))
        .find((button) => button.getAttribute('aria-label') === '创建新助手' || button.textContent.includes('创建新助手')));
      await Promise.resolve();
      await Promise.resolve();
    });

    await expandSkills();
    const installedGroup = container.querySelector('.cc-agent-available-group');
    expect(installedGroup.querySelectorAll('.cc-agent-selected-skill')).toHaveLength(3);
    expect(installedGroup.textContent).toContain('My Private Review');
    expect(installedGroup.textContent).toContain('我的 Skill');
    expect(installedGroup.textContent).toContain('Computer Formatter');
    expect(installedGroup.textContent).toContain('本地 Skill');

    const localDraftRow = Array.from(installedGroup.querySelectorAll('.cc-agent-selected-skill'))
      .find((row) => row.textContent.includes('Local Draft Skill'));
    expect(localDraftRow.textContent).toContain('仅本地');
    expect(localDraftRow.querySelector('.cc-agent-skill-row-action').disabled).toBe(false);
    expect(localDraftRow.querySelector('.cc-agent-skill-row-action').title).toBe('同步并添加');

    await act(async () => {
      Simulate.click(localDraftRow.querySelector('.cc-agent-skill-row-action'));
    });
    const localDetail = document.body.querySelector('.cc-agent-skill-detail-dialog');
    expect(localDetail?.textContent).toContain('仅保存在本机');
    expect(localDetail?.textContent).toContain('不包含密钥或私密数据');
    expect(Array.from(localDetail.querySelectorAll('button'))
      .some((button) => button.textContent.includes('同步并添加'))).toBe(true);
    await act(async () => {
      Simulate.click(localDetail.querySelector('.cc-dialog-close'));
    });

    const privateRow = Array.from(installedGroup.querySelectorAll('.cc-agent-selected-skill'))
      .find((row) => row.textContent.includes('My Private Review'));
    await act(async () => {
      Simulate.click(privateRow.querySelector('.cc-agent-skill-row-action'));
    });
    expect(container.querySelector('[data-skill-panel-tab="selected"]')?.textContent).toBe('已选1');
    expect(privateRow.querySelector('.lucide-check')).not.toBeNull();
  });

  test('syncs a local Skill with consent, selects it, and binds it after creation', async () => {
    const contentHash = '9'.repeat(64);
    api.getLocalSkills.mockResolvedValue({
      skills: [{
        local_skill_id: 'draft-1',
        name: 'Local Draft Skill',
        description: 'Not synchronized yet.',
        source: 'user',
      }],
    });
    api.shareLocalSkill.mockResolvedValue({
      skill: { id: 'alice/local-draft' },
      latestVersion: '1.0.0',
      contentHash,
    });
    api.getBotDefinitionSkills.mockResolvedValue({ revision: 2, skills: [] });

    await act(async () => {
      root.render(React.createElement(AgentStoreModal, {
        onClose: vi.fn(),
        user: { uid: 7 },
      }));
      await Promise.resolve();
    });
    await act(async () => {
      Simulate.click(Array.from(container.querySelectorAll('button'))
        .find((button) => button.getAttribute('aria-label') === '创建新助手' || button.textContent.includes('创建新助手')));
      await Promise.resolve();
      await Promise.resolve();
    });

    await expandSkills();
    const localRow = Array.from(container.querySelectorAll('.cc-agent-available-group .cc-agent-selected-skill'))
      .find((row) => row.textContent.includes('Local Draft Skill'));
    await act(async () => {
      Simulate.click(localRow.querySelector('.cc-agent-skill-row-action'));
    });
    const detail = document.body.querySelector('.cc-agent-skill-detail-dialog');
    await act(async () => {
      Simulate.click(Array.from(detail.querySelectorAll('button'))
        .find((button) => button.textContent.includes('同步并添加')));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.shareLocalSkill).toHaveBeenCalledWith('draft-1', '', 7);
    expect(document.body.querySelector('.cc-agent-skill-detail-dialog')).toBeNull();
    expect(container.querySelector('[data-skill-panel-tab="selected"]')?.textContent).toBe('已选1');
    expect(container.querySelector('.cc-agent-skill-sync-feedback')?.textContent)
      .toContain('已同步并添加');

    const form = container.querySelector('.cc-agent-create-form');
    await act(async () => {
      Simulate.change(form.querySelector('input[type="text"]'), { target: { value: '本地能力助手' } });
    });
    await act(async () => {
      Simulate.submit(form);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.updateBotDefinitionSkills).toHaveBeenCalledWith(91, 2, [{
      source: 'skillhub',
      skillId: 'alice/local-draft',
      version: '1.0.0',
      contentHash,
    }]);
    expect(container.textContent).toContain('创建成功');
  });

  test('keeps a local Skill unselected and offers retry when synchronization fails', async () => {
    api.getLocalSkills.mockResolvedValue({
      skills: [{
        local_skill_id: 'private-notes',
        name: 'Private Notes',
        source: 'user',
      }],
    });
    api.shareLocalSkill.mockRejectedValue(new Error('SkillHub fetch failed'));

    await act(async () => {
      root.render(React.createElement(AgentStoreModal, {
        onClose: vi.fn(),
        user: { uid: 7 },
      }));
      await Promise.resolve();
    });
    await act(async () => {
      Simulate.click(Array.from(container.querySelectorAll('button'))
        .find((button) => button.getAttribute('aria-label') === '创建新助手' || button.textContent.includes('创建新助手')));
      await Promise.resolve();
      await Promise.resolve();
    });

    await expandSkills();
    const localRow = container.querySelector('.cc-agent-available-group .cc-agent-selected-skill');
    await act(async () => {
      Simulate.click(localRow.querySelector('.cc-agent-skill-row-action'));
    });
    const detail = document.body.querySelector('.cc-agent-skill-detail-dialog');
    const syncButton = Array.from(detail.querySelectorAll('button'))
      .find((button) => button.textContent.includes('同步并添加'));
    await act(async () => {
      Simulate.click(syncButton);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(detail.querySelector('[role="alert"]')?.textContent).toContain('SkillHub fetch failed');
    expect(detail.querySelector('[role="alert"]')?.textContent).toContain('可以稍后重试');
    expect(syncButton.disabled).toBe(false);
    expect(container.querySelector('[data-skill-panel-tab="selected"]')?.textContent).toBe('已选0');
  });

  test('does not recommend a weakly related SkillHub result', async () => {
    api.searchSkillHubSkills.mockResolvedValue({
      skills: [{
        id: 'catsco-prompt-editor',
        name: 'catsco-prompt-editor',
        description: 'Safely inspect and apply prompt changes.',
      }],
    });

    await act(async () => {
      root.render(React.createElement(AgentStoreModal, {
        onClose: vi.fn(),
        user: { uid: 7 },
      }));
      await Promise.resolve();
    });
    await act(async () => {
      Simulate.click(Array.from(container.querySelectorAll('button'))
        .find((button) => button.getAttribute('aria-label') === '创建新助手' || button.textContent.includes('创建新助手')));
      await Promise.resolve();
      await Promise.resolve();
    });

    await expandSkills();
    expect(container.querySelector('.cc-agent-skill-recommended-badge')).toBeNull();
    expect(container.querySelector('.cc-agent-skill-group-empty')?.textContent)
      .toContain('暂无可用技能');
  });

  test('distinguishes an unavailable recommendation service from no matching Skill', async () => {
    api.searchSkillHubSkills.mockRejectedValue(new Error('fetch failed'));

    await act(async () => {
      root.render(React.createElement(AgentStoreModal, {
        onClose: vi.fn(),
        user: { uid: 7 },
      }));
      await Promise.resolve();
    });
    await act(async () => {
      Simulate.click(Array.from(container.querySelectorAll('button'))
        .find((button) => button.getAttribute('aria-label') === '创建新助手' || button.textContent.includes('创建新助手')));
      await Promise.resolve();
      await Promise.resolve();
    });

    await expandSkills();
    const recommendationState = container.querySelector('.cc-agent-available-group .cc-agent-skill-group-empty');
    expect(recommendationState?.textContent).toContain('暂时没有可用技能');
    expect(recommendationState?.textContent).toContain('可浏览技能目录，或创建后再添加');
    expect(recommendationState?.textContent).not.toContain('暂无可用技能');
    expect(container.querySelector('.cc-agent-skill-recommendation-state')).toBeNull();
  });

  test('selects SkillHub abilities in a portal and binds them after creating the assistant', async () => {
    const contentHash = 'a'.repeat(64);
    api.searchSkillHubSkills.mockResolvedValue({
      skills: [{
        id: 'code-review',
        name: '代码审查',
        description: '检查代码质量与潜在问题',
        author: 'CatsCo',
        latest_version: '1.2.0',
        content_hash: contentHash,
      }],
    });
    api.getBotDefinitionSkills.mockResolvedValue({ revision: 4, skills: [] });
    api.updateBotDefinitionSkills.mockResolvedValue({ revision: 5, skills: [] });

    await act(async () => {
      root.render(React.createElement(AgentStoreModal, {
        onClose: vi.fn(),
        user: { uid: 7 },
      }));
      await Promise.resolve();
    });

    await act(async () => {
      Simulate.click(Array.from(container.querySelectorAll('button'))
        .find((button) => button.getAttribute('aria-label') === '创建新助手' || button.textContent.includes('创建新助手')));
    });

    const form = container.querySelector('.cc-agent-create-form');
    await expandSkills();
    expect(form.querySelector('.cc-agent-skill-recommended-badge')).not.toBeNull();

    await act(async () => {
      Simulate.click(form.querySelector('.cc-agent-add-skill'));
      await Promise.resolve();
      await Promise.resolve();
    });

    const picker = document.body.querySelector('.cc-agent-skill-picker');
    expect(picker).not.toBeNull();
    expect(picker.getAttribute('aria-modal')).toBe('true');
    const skillOption = picker.querySelector('.cc-agent-skill-option');
    expect(skillOption.textContent).toContain('代码审查');

    await act(async () => Simulate.click(skillOption));
    expect(skillOption.getAttribute('aria-pressed')).toBe('true');

    await act(async () => {
      Simulate.click(Array.from(picker.querySelectorAll('button'))
        .find((button) => button.textContent.includes('完成')));
    });
    expect(document.body.querySelector('.cc-agent-skill-picker')).toBeNull();
    await act(async () => {
      Simulate.click(form.querySelector('[data-skill-panel-tab="selected"]'));
    });
    expect(form.querySelector('.cc-agent-selected-skill')?.textContent).toContain('代码审查');

    await act(async () => {
      Simulate.change(form.querySelector('input[type="text"]'), { target: { value: '审查助手' } });
    });
    await act(async () => {
      Simulate.submit(form);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.getBotDefinitionSkills).toHaveBeenCalledWith(91);
    expect(api.updateBotDefinitionSkills).toHaveBeenCalledWith(91, 4, [{
      source: 'skillhub',
      skillId: 'code-review',
      version: '1.2.0',
      contentHash,
    }]);
    expect(container.textContent).toContain('创建成功');
    expect(container.querySelector('.cc-agent-success-layout')).not.toBeNull();
    expect(container.querySelector('.cc-agent-manager-body').classList.contains('cc-agent-manager-success-body')).toBe(true);
    expect(container.querySelectorAll('.cc-agent-capability-sector')).toHaveLength(5);
    expect(container.querySelectorAll('.cc-agent-capability-bar')).toHaveLength(5);
    expect(container.querySelector('.cc-agent-success-summary')?.textContent).toContain('API Key');
    expect(container.textContent).toContain('可切换模型提高 Agent 能力');
  });

  test('keeps the assistant when post-create Skill binding fails', async () => {
    const contentHash = 'b'.repeat(64);
    api.searchSkillHubSkills.mockResolvedValue({
      skills: [{
        id: 'research',
        name: '研究整理',
        latest_version: '2.0.0',
        content_hash: contentHash,
      }],
    });
    api.updateBotDefinitionSkills.mockRejectedValue(new Error('版本冲突'));

    await act(async () => {
      root.render(React.createElement(AgentStoreModal, {
        onClose: vi.fn(),
        user: { uid: 7 },
      }));
      await Promise.resolve();
    });
    await act(async () => {
      Simulate.click(Array.from(container.querySelectorAll('button'))
        .find((button) => button.getAttribute('aria-label') === '创建新助手' || button.textContent.includes('创建新助手')));
    });
    await expandSkills();
    await act(async () => {
      Simulate.click(container.querySelector('.cc-agent-add-skill'));
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      Simulate.click(document.body.querySelector('.cc-agent-skill-option'));
    });
    await act(async () => {
      Simulate.click(Array.from(document.body.querySelectorAll('.cc-agent-skill-picker button'))
        .find((button) => button.textContent.includes('完成')));
    });
    await act(async () => {
      Simulate.change(container.querySelector('.cc-agent-create-form input[type="text"]'), {
        target: { value: '研究助手' },
      });
    });
    await act(async () => {
      Simulate.submit(container.querySelector('.cc-agent-create-form'));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.createBot).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.cc-agent-skill-binding-warning')?.textContent)
      .toContain('助手已创建，但 Skill 未全部添加：版本冲突');
  });

  test('opens a requested friend assistant directly to its available profile', async () => {
    api.getMyBots.mockResolvedValue({ bots: [
      { uid: 42, display_name: 'My assistant', relation: 'owner', is_owner: true },
    ] });
    api.getAgents.mockResolvedValue({ agents: [
      { uid: 51, display_name: 'Friend assistant', username: 'friend-ai', relation: 'friend', is_bot: true },
    ] });
    await act(async () => {
      root.render(React.createElement(AgentStoreModal, {
        initialAgentId: '51', onClose: vi.fn(), user: { uid: 7 },
      }));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.querySelector('.cc-agent-manage-form')).toBeNull();
    expect(container.querySelector('[aria-label="Friend assistant 资料"]')).not.toBeNull();
    expect(container.querySelector('.v3-agent-card').textContent).toContain('Friend assistant');
    expect(container.querySelectorAll('.v3-agent-card')).toHaveLength(1);
    expect(api.updateBot).not.toHaveBeenCalled();
  });

  test('opens a requested owned assistant directly in the management view', async () => {
    api.getMyBots.mockResolvedValue({
      bots: [{
        id: 42,
        uid: 42,
        username: 'dev-agent',
        display_name: 'Dev Agent',
        avatar_url: '/uploads/dev.png',
        relation: 'owner',
        is_owner: true,
        visibility: 'public',
        role: 'writing',
        description: '整理、改写并输出结构清晰的内容。',
      }],
    });

    await act(async () => {
      root.render(React.createElement(AgentStoreModal, {
        initialAgentId: 42,
        onClose: vi.fn(),
        user: { uid: 7 },
      }));
      await Promise.resolve();
      await Promise.resolve();
    });

    const settingTriggers = Array.from(container.querySelectorAll('button.cc-agent-manage-section-trigger'));
    expect(settingTriggers.map((trigger) => trigger.querySelector('strong').textContent)).toEqual(['基本信息', '连接与凭证', '使用与协作', '行为与能力', 'Daily Notes']);
    expect(container.querySelector('.cc-agent-manager-tabs')).toBeNull();
    expect(container.querySelector('[aria-label="返回助手列表"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="分享助手"]')).not.toBeNull();
    expect(container.querySelector('.cc-agent-manager-title').textContent).toContain('管理助手 · Dev Agent');
    expect(container.querySelector('.cc-agent-manage-context')).toBeNull();
    const basicTrigger = settingTriggers.find((button) => button.textContent.includes('基本信息'));
    expect(basicTrigger?.getAttribute('aria-expanded')).toBe('true');
    expect(basicTrigger?.querySelector('.cc-agent-manage-section-icon')).toBeNull();
    expect(settingTriggers.filter((button) => button.getAttribute('aria-expanded') === 'true')).toHaveLength(1);
    expect(container.querySelector('.cc-agent-capability-viz.is-compact')).not.toBeNull();
    expect(container.querySelector('.cc-agent-manager-body input[type="text"]')?.value).toBe('Dev Agent');
    expect(container.querySelector('.cc-agent-manage-role-select')).toBeNull();
    expect(container.querySelector('.cc-agent-manage-description')?.value)
      .toBe('整理、改写并输出结构清晰的内容。');
    expect(
      Array.from(container.querySelectorAll('.cc-agent-manager-body .oc-form-group > label'))
        .map((label) => label.textContent),
    ).toEqual(['头像', '名称', '用途说明 选填']);
    expect(container.querySelectorAll('.cc-agent-capability-viz.is-compact .cc-agent-capability-bar')).toHaveLength(5);
    expect(container.textContent).not.toContain('还没有你创建的 AI 助手');

    await act(async () => {
      Simulate.change(container.querySelector('.cc-agent-manage-description'), {
        target: { value: '检索资料并形成可靠结论。' },
      });
    });

    const behaviorTrigger = settingTriggers.find((button) => button.textContent.includes('行为与能力'));
    await act(async () => Simulate.click(behaviorTrigger));
    const positioningCard = container.querySelector('.cc-agent-positioning-card');
    expect(positioningCard?.querySelector('h3')?.textContent).toBe('定位模板');
    expect(positioningCard?.querySelector('.cc-agent-positioning-select')).not.toBeNull();
    expect(positioningCard?.querySelector('p')).toBeNull();
    expect(positioningCard?.querySelector('.cc-agent-manage-role-guidance')).toBeNull();
    await act(async () => {
      Simulate.click(container.querySelector('.cc-agent-positioning-select .v3-custom-model-select-trigger'));
    });
    const researchOption = Array.from(document.body.querySelectorAll('[role="option"]'))
      .find((option) => option.textContent.includes('研究'));
    await act(async () => Simulate.click(researchOption));
    await act(async () => {
      Simulate.submit(container.querySelector('.cc-agent-manage-form'));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(api.updateBot).toHaveBeenCalledWith(42, expect.objectContaining({
      display_name: 'Dev Agent',
      role: 'research',
      description: '检索资料并形成可靠结论。',
    }));
  });

  test('opens cloud management and focuses the requested worker when multiple workers exist', async () => {
    api.getMyBots.mockResolvedValue({
      bots: [{
        id: 101,
        uid: 101,
        username: 'worker-a',
        display_name: 'Worker A',
        tenant_name: 'tenant-worker-a',
        relation: 'owner',
        is_owner: true,
      }, {
        id: 202,
        uid: 202,
        username: 'worker-b',
        display_name: 'Worker B',
        tenant_name: 'tenant-worker-b',
        relation: 'owner',
        is_owner: true,
      }],
    });
    api.getCloudWorkers.mockResolvedValue({
      quota: { enabled: true, total: 3, used: 2, remaining: 1 },
      workers: [{ uid: 101, tenant_name: 'tenant-worker-a', cloud_status: 'running', deployment_profile: 'dedicated_ecs' }, {
        uid: 202,
        tenant_name: 'tenant-worker-b',
        cloud_status: 'running',
        deployment_profile: 'packed_shared',
        backend: 'packed',
      }],
    });

    await act(async () => {
      root.render(React.createElement(AgentStoreModal, {
        initialAgentId: 202,
        initialCloudWorker: { workerUid: 202, tenantName: 'tenant-worker-b' },
        onClose: vi.fn(),
        user: { uid: 7 },
      }));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.textContent).toContain('云托管管理');
    expect(container.querySelector('.cc-agent-manager-tabs')).toBeNull();
    expect(container.querySelector('.cc-agent-manage-form')).toBeNull();
    const focusedWorker = container.querySelector('[data-focused-worker="true"]');
    expect(focusedWorker).toBeTruthy();
    expect(focusedWorker.textContent).toContain('Worker B');
    expect(focusedWorker.textContent).not.toContain('Worker A');
    expect(focusedWorker.textContent).toContain('共享机');
    expect(focusedWorker.querySelector('.cloud-upgrade-card')).not.toBeNull();
    const dedicatedWorker = [...container.querySelectorAll('.cc-cloud-worker')]
      .find((card) => card.textContent.includes('Worker A'));
    expect(dedicatedWorker.textContent).toContain('独享 ECS');
    expect(dedicatedWorker.querySelector('.cloud-upgrade-card')).toBeNull();
  });

  test('keeps update loading state until the roster reports the target app version', async () => {
    vi.useFakeTimers();
    api.getMyBots.mockResolvedValue({
      bots: [{
        id: 42,
        uid: 42,
        username: 'worker-a',
        display_name: 'Worker A',
        tenant_name: 'tenant-worker-a',
        relation: 'owner',
        is_owner: true,
      }],
    });
    api.getCloudWorkerMeta.mockResolvedValue({
      images: [],
      releases: [{ version: '1.5.0' }],
      actions: { create: true, update: true, rollback: true, reset: true, delete: true },
    });
    let rosterVersion = '1.4.0';
    let rosterOperationStatus = '';
    api.getCloudWorkers.mockImplementation(async () => ({
      quota: { enabled: true, total: 3, used: 1, remaining: 2 },
      workers: [{
        uid: 42,
        tenant_name: 'tenant-worker-a',
        cloud_status: 'running',
        runtime_status: 'connected',
        deployment_profile: 'dedicated_ecs',
        app_version: rosterVersion,
        operation_status: rosterOperationStatus,
      }],
    }));
    api.updateCloudWorker.mockResolvedValue({
      status: 'pending',
      operation_id: 'op-1',
      action: 'update',
    });
    api.getCloudWorkerOperation.mockResolvedValue({
      operation_id: 'op-1',
      status: 'succeeded',
      action: 'update',
    });

    const settle = async (ticks = 8) => {
      for (let index = 0; index < ticks; index += 1) await Promise.resolve();
    };
    await act(async () => {
      root.render(<FeedbackProvider><AgentStoreModal
        initialAgentId={42}
        initialCloudWorker={{ workerUid: 42, tenantName: 'tenant-worker-a' }}
        onClose={vi.fn()}
        user={{ uid: 7 }}
      /></FeedbackProvider>);
      await settle();
    });

    const workerCard = container.querySelector('.cc-cloud-worker');
    expect(workerCard.textContent).toContain('1.4.0');
    const updateButton = Array.from(container.querySelectorAll('.cc-cloud-worker-actions button'))
      .find((button) => button.textContent.includes('更新'));
    await act(async () => {
      Simulate.click(updateButton);
      await settle(2);
    });
    const confirm = document.body.querySelector('.cc-confirm-overlay .cc-confirm-submit');
    expect(confirm).toBeTruthy();
    await act(async () => {
      Simulate.click(confirm);
      await settle();
    });

    // The provider script finished and the operation is succeeded, but the
    // cached roster still contains the old version. Keep the spinner/banner up.
    expect(workerCard.textContent).toContain('1.4.0');
    expect(container.querySelector('.cc-cloud-operation-status').textContent)
      .toContain('更新完成，正在等待新版本生效');
    expect(updateButton.textContent).toContain('更新中...');
    expect(document.body.textContent).not.toContain('应用更新完成');

    // A background roster refresh may observe the provider operation as
    // running and then finished while the cached app version is still old.
    // The local action must keep owning the loading lock through that race.
    rosterOperationStatus = 'running';
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
      await settle(16);
    });
    rosterOperationStatus = '';
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
      await settle(16);
    });
    expect(workerCard.textContent).toContain('1.4.0');
    expect(container.querySelector('.cc-cloud-operation-status').textContent)
      .toContain('更新完成，正在等待新版本生效');
    expect(updateButton.textContent).toContain('更新中...');
    expect(document.body.textContent).not.toContain('应用更新完成');

    rosterVersion = '1.5.0';
    await act(async () => {
      vi.advanceTimersByTime(2_000);
      await settle(12);
    });

    expect(container.querySelector('.cc-cloud-worker').textContent).toContain('1.5.0');
    expect(container.querySelector('.cc-cloud-operation-status')).toBeNull();
    expect(document.body.textContent).toContain('应用更新完成');
  });

  test('keeps roster counts and assistant actions without the overview panel', async () => {
    api.getMyBots.mockResolvedValue({
      bots: [
        {
          id: 42,
          username: 'review-agent',
          display_name: 'Review Agent',
          relation: 'owner',
          is_owner: true,
          visibility: 'public',
        },
        {
          id: 43,
          username: 'private-agent',
          display_name: 'Private Agent',
          relation: 'owner',
          is_owner: true,
          visibility: 'private',
          tenant_name: 'catsco-cloud',
        },
      ],
    });
    api.getAgents.mockResolvedValue({
      agents: [{
        uid: 42,
        username: 'review-agent',
        display_name: 'Review Agent',
        relation: 'owner',
        is_bot: true,
        is_online: true,
      }],
    });

    await act(async () => {
      root.render(React.createElement(AgentStoreModal, {
        onClose: vi.fn(),
        user: { uid: 7 },
      }));
      await Promise.resolve();
      await Promise.resolve();
    });

    const stats = Array.from(container.querySelectorAll('.cc-agent-roster-filters > button'))
      .map((item) => item.textContent);
    expect(stats).toEqual(['全部2', '我创建的2', '已添加的0']);
    expect(container.querySelector('.cc-agent-overview')).toBeNull();
    expect(container.querySelector('.cc-agent-hub-grid')).not.toBeNull();
    expect(container.querySelectorAll('.cc-agent-hub-grid .v3-agent-card')).toHaveLength(2);
    expect(container.querySelector('.cc-agent-manager-create-action')).toBeNull();
    expect(container.querySelector('.cc-agent-hub-create')?.textContent).toContain('创建新助手');
    expect(Array.from(container.querySelectorAll('.cc-agent-card-title-row .v3-agent-visibility-badge'))
      .map((badge) => badge.textContent)).toEqual(expect.arrayContaining(['公开', '私有']));
    const manageButton = container.querySelector('.cc-agent-card-manage');
    const entryButton = Array.from(container.querySelectorAll('.cc-agent-card-action'))
      .find((button) => button.textContent.includes('分享助手'));
    expect(manageButton?.textContent).toBe('管理');
    expect(manageButton?.classList.contains('oc-btn-default')).toBe(true);
    expect(entryButton?.classList.contains('oc-btn-default')).toBe(true);
    expect(manageButton?.querySelector('.lucide-settings-2')).not.toBeNull();
    expect(container.querySelector('[aria-label="删除助手 Review Agent"]')?.textContent).toBe('');
    expect(container.querySelector('[aria-label="删除助手 Private Agent"]')).toBeNull();
    expect(container.querySelector('.cc-agent-usage-guide')).toBeNull();
  });

  test('keeps the invite-code action stable while copy feedback changes', async () => {
    vi.useFakeTimers();
    api.getMyBots.mockResolvedValue({
      bots: [{
        id: 42,
        username: 'review-agent',
        display_name: 'Review Agent',
        relation: 'owner',
        is_owner: true,
        visibility: 'public',
      }],
    });
    api.getBotInviteCode.mockResolvedValue({ code: 'CBBEDC7C5FC0' });

    await act(async () => {
      root.render(React.createElement(AgentStoreModal, {
        onClose: vi.fn(),
        user: { uid: 7 },
      }));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    const inviteButton = container.querySelector('.cc-agent-card-invite-code');
    const card = inviteButton.closest('.v3-agent-card');
    expect(inviteButton.textContent).toContain('CBBEDC7C5FC0');
    expect(inviteButton.textContent).not.toContain('已复制');
    expect(inviteButton.querySelector('.lucide-copy')).not.toBeNull();

    await act(async () => {
      Simulate.click(inviteButton);
      await Promise.resolve();
    });

    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('CBBEDC7C5FC0');
    expect(api.generateBotInviteCode).not.toHaveBeenCalled();
    expect(inviteButton.textContent).toContain('CBBEDC7C5FC0');
    expect(inviteButton.querySelector('.lucide-check')).not.toBeNull();

    await act(async () => {
      Simulate.click(card);
      vi.advanceTimersByTime(2000);
    });

    expect(inviteButton.textContent).toContain('CBBEDC7C5FC0');
    expect(inviteButton.querySelector('.lucide-copy')).not.toBeNull();
    expect(inviteButton.classList.contains('cc-agent-card-invite-code')).toBe(true);
  });

  test('keeps invite-code regeneration behind confirmation', async () => {
    api.getMyBots.mockResolvedValue({
      bots: [{
        id: 42,
        username: 'review-agent',
        display_name: 'Review Agent',
        relation: 'owner',
        is_owner: true,
        visibility: 'public',
      }],
    });
    api.getBotInviteCode.mockResolvedValue({ code: 'CBBEDC7C5FC0' });
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);

    await act(async () => {
      root.render(React.createElement(AgentStoreModal, {
        onClose: vi.fn(),
        user: { uid: 7 },
      }));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    const regenerateButton = Array.from(container.querySelectorAll('.cc-agent-card-action'))
      .find((button) => button.textContent === '重新生成');
    await act(async () => {
      Simulate.click(regenerateButton);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(confirmSpy).toHaveBeenCalled();
    expect(api.generateBotInviteCode).toHaveBeenCalledWith(42);
    confirmSpy.mockRestore();
  });

  test('does not apply a completed avatar upload to a different managed assistant', async () => {
    let resolveUpload;
    api.uploadFile.mockReturnValue(new Promise((resolve) => {
      resolveUpload = resolve;
    }));
    api.getMyBots.mockResolvedValue({
      bots: [
        {
          id: 42,
          username: 'alpha-agent',
          display_name: 'Alpha Agent',
          relation: 'owner',
          is_owner: true,
          avatar_url: '/uploads/alpha.png',
          visibility: 'public',
        },
        {
          id: 43,
          username: 'beta-agent',
          display_name: 'Beta Agent',
          relation: 'owner',
          is_owner: true,
          avatar_url: '/uploads/beta.png',
          visibility: 'public',
        },
      ],
    });

    await act(async () => {
      root.render(React.createElement(AgentStoreModal, {
        onClose: vi.fn(),
        user: { uid: 7 },
      }));
      await Promise.resolve();
      await Promise.resolve();
    });

    const alphaCard = Array.from(container.querySelectorAll('.v3-agent-card'))
      .find((card) => card.textContent.includes('Alpha Agent'));
    await act(async () => Simulate.click(alphaCard.querySelector('.cc-agent-card-manage')));

    const fileInput = container.querySelector('input[type="file"]');
    Object.defineProperty(fileInput, 'files', {
      configurable: true,
      value: [new File(['avatar'], 'alpha.png', { type: 'image/png' })],
    });
    await act(async () => {
      Simulate.change(fileInput);
      await Promise.resolve();
    });
    expect(api.uploadFile).toHaveBeenCalledTimes(1);

    const cancelManageButton = Array.from(container.querySelectorAll('.cc-agent-manage-actions button'))
      .find((button) => button.textContent.includes('返回'));
    await act(async () => Simulate.click(cancelManageButton));
    const betaCard = Array.from(container.querySelectorAll('.v3-agent-card'))
      .find((card) => card.textContent.includes('Beta Agent'));
    await act(async () => Simulate.click(betaCard.querySelector('.cc-agent-card-manage')));

    await act(async () => {
      resolveUpload({ url: '/uploads/old-alpha-upload.png' });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.querySelector('.cc-agent-manager-body input[type="text"]').value).toBe('Beta Agent');
    expect(container.querySelector('.cc-agent-manager-body .oc-avatar-img')?.getAttribute('src'))
      .toBe('/uploads/beta.png');
  });

  test('summarizes the current capability configuration and opens SkillHub', async () => {
    const onOpenSkillHub = vi.fn();
    api.getBotDefinitionSkills.mockResolvedValue({
      revision: 3,
      skills: [
        { source: 'skillhub', skillId: 'tools/review', version: '1.0.0' },
        { source: 'skillhub', skillId: 'tools/pdf', version: '2.0.0' },
      ],
    });
    api.getMyBots.mockResolvedValue({
      bots: [{
        id: 42,
        uid: 42,
        username: 'dev-agent',
        display_name: 'Dev Agent',
        relation: 'owner',
        is_owner: true,
        visibility: 'public',
      }],
    });

    await act(async () => {
      root.render(React.createElement(AgentStoreModal, {
        initialAgentId: 42,
        onOpenSkillHub,
        onClose: vi.fn(),
        user: { uid: 7 },
      }));
      await Promise.resolve();
      await Promise.resolve();
    });

    const behaviorTrigger = Array.from(container.querySelectorAll('.cc-agent-manage-section-trigger'))
      .find((button) => button.textContent.includes('行为与能力'));
    expect(behaviorTrigger?.getAttribute('aria-expanded')).toBe('false');
    await act(async () => {
      Simulate.click(behaviorTrigger);
      await Promise.resolve();
      await Promise.resolve();
    });
    const summary = container.querySelector('.cc-agent-capability-summary');
    const behavior = container.querySelector('.cc-agent-behavior-card');
    expect(behaviorTrigger?.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('.cc-agent-manager-body input[type="text"]')).toBeNull();
    expect(behavior?.textContent).toContain('助手设定');
    expect(behavior?.textContent).toContain('默认设定');
    expect(summary?.textContent).toContain('能力配置');
    expect(summary?.textContent).toContain('已启用 2 个 Skill');
    const toggle = container.querySelector('[role="switch"][aria-label="自动完善能力介绍"]');
    expect(api.getSkillSummarySetting).toHaveBeenCalledWith(42);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(api.setSkillSummarySetting).not.toHaveBeenCalled();
    api.setSkillSummarySetting.mockResolvedValueOnce({ enabled: true, revision: 'owner1' });
    await act(async () => { Simulate.click(toggle); });
    expect(api.setSkillSummarySetting).toHaveBeenCalledWith(42, true, 'off');
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    api.setSkillSummarySetting.mockRejectedValueOnce(new Error('changed'));
    await act(async () => { Simulate.click(toggle); });
    expect(api.setSkillSummarySetting).toHaveBeenCalledWith(42, false, 'owner1');
    expect(container.textContent).toContain('请重新加载');
    api.getSkillSummarySetting.mockResolvedValueOnce({ enabled: false, legacy: true, revision: 'batch1' });
    await act(async () => { Simulate.click(container.querySelector('.cc-agent-summary-setting .oc-btn')); });
    expect(container.textContent).toContain('已有单独授权');
    expect(api.setSkillSummarySetting).toHaveBeenCalledTimes(2);
    expect(container.textContent).not.toContain('技能可见范围');

    await act(async () => {
      Simulate.click(summary.querySelector('.cc-agent-open-skillhub'));
    });
    expect(onOpenSkillHub).toHaveBeenCalledWith(42, expect.objectContaining({ display_name: 'Dev Agent' }));
  });

  test('shows shared artifact governance and saves the member upload policy', async () => {
    const onOpenCloudArtifacts = vi.fn();
    api.getCloudArtifacts.mockResolvedValue({
      artifacts: [
        { id: 'a1', creator_type: 'user', uploader_uid: '7', uploader_name: 'Cycren' },
        { id: 'a2', creator_type: 'user', uploader_uid: '9', uploader_name: 'Uma' },
        { id: 'a3', creator_type: 'agent', creator_uid: '42', creator_name: 'Dev Agent' },
      ],
    });
    api.getMyBots.mockResolvedValue({
      bots: [{
        id: 42,
        uid: 42,
        username: 'dev-agent',
        display_name: 'Dev Agent',
        relation: 'owner',
        is_owner: true,
        visibility: 'public',
        artifact_upload_enabled: true,
      }],
    });

    await act(async () => {
      root.render(React.createElement(AgentStoreModal, {
        initialAgentId: 42,
        onOpenCloudArtifacts,
        onClose: vi.fn(),
        user: { uid: 7 },
      }));
      await Promise.resolve();
      await Promise.resolve();
    });

    const collaborationTrigger = Array.from(container.querySelectorAll('.cc-agent-manage-section-trigger'))
      .find((button) => button.textContent.includes('使用与协作'));
    await act(async () => {
      Simulate.click(collaborationTrigger);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.textContent).toContain('共享成果');
    expect(container.querySelector('.cc-agent-artifact-settings h3').textContent).toContain('共享成果· 3');
    expect(container.textContent).toContain('成员上传后直接展示，无需审批');

    const manageArtifacts = Array.from(container.querySelectorAll('button'))
      .find((button) => button.textContent.includes('管理成果'));
    await act(async () => Simulate.click(manageArtifacts));
    expect(onOpenCloudArtifacts).toHaveBeenCalledWith(42, expect.objectContaining({ display_name: 'Dev Agent' }));

    const uploadSwitch = container.querySelector('[role="switch"][aria-label="允许成员上传共享成果"]');
    expect(uploadSwitch.getAttribute('aria-checked')).toBe('true');
    await act(async () => Simulate.click(uploadSwitch));
    expect(uploadSwitch.getAttribute('aria-checked')).toBe('false');

    await act(async () => {
      Simulate.submit(container.querySelector('.cc-agent-manage-form'));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(api.updateBot).toHaveBeenCalledWith(42, expect.objectContaining({
      artifact_upload_enabled: false,
    }));
  });

  test('switches to the dedicated cloud panel when managed hosting is selected', async () => {
    api.getMyBots.mockResolvedValue({
      bots: [{
        id: 92,
        uid: 92,
        tenant_name: 'tenant-a',
        username: 'bot-cloud-1',
        display_name: '云端审查助手',
        relation: 'owner',
        is_owner: true,
        is_online: true,
        visibility: 'public',
        app_version: '1.4.9',
      }],
    });
    api.getCloudWorkers.mockResolvedValue({
      quota: { enabled: true, total: 3, used: 1, remaining: 2 },
      workers: [{
        tenant_name: 'tenant-a',
        status: 'unknown',
        version: '1.4.8',
        image_id: '79f5b7f4-c06e-4f97-90fa-d69566f23d63',
        app_version: '',
      }],
    });

    await act(async () => {
      root.render(React.createElement(AgentStoreModal, {
        onClose: vi.fn(),
        user: { uid: 7 },
      }));
      await Promise.resolve();
      await Promise.resolve();
    });

    const createTab = Array.from(container.querySelectorAll('button'))
      .find((button) => button.getAttribute('aria-label') === '创建新助手' || button.textContent.includes('创建新助手'));
    await act(async () => {
      Simulate.click(createTab);
      await Promise.resolve();
    });

    // Self-hosted form is shown by default.
    expect(Array.from(container.querySelectorAll('button'))
      .some((button) => button.textContent === '创建助手')).toBe(true);
    expect(container.textContent).not.toContain('云托管创建权益');

    // Select managed hosting -> the cloud panel replaces the self-hosted form.
    await selectManagedHosting();

    expect(container.textContent).toContain('云托管创建权益');
    expect(container.textContent).toContain('1/3 已使用');
    expect(Array.from(container.querySelectorAll('button'))
      .some((button) => button.textContent.includes('创建云托管员工'))).toBe(true);
    expect(container.textContent).toContain('云端审查助手');
    expect(container.textContent).toContain('在线');
    expect(container.textContent).toContain('应用版本 暂未读取');
    expect(container.textContent).not.toContain('应用版本 1.4.9');
    expect(container.textContent).not.toContain('状态同步中');
    // Self-hosted form is gone while managed is active.
    expect(container.querySelector('.cc-agent-create-form')).toBeNull();

    // Switching back to self-hosted restores the original form.
    const selfHostedRadio = container.querySelectorAll('.cc-agent-hosting input[name="hosting"]')[0];
    await act(async () => {
      Simulate.change(selfHostedRadio, { target: { checked: true } });
      await Promise.resolve();
    });
    expect(Array.from(container.querySelectorAll('button'))
      .some((button) => button.textContent === '创建助手')).toBe(true);
    expect(container.textContent).not.toContain('创建云托管员工');
  });

  test('does not present an exhausted cloud right as remaining capacity', async () => {
    api.getCloudWorkers.mockResolvedValue({
      quota: { enabled: true, total: 1, used: 1, remaining: 0 },
      workers: [],
    });

    await act(async () => {
      root.render(React.createElement(AgentStoreModal, {
        onClose: vi.fn(),
        user: { uid: 895 },
      }));
      await Promise.resolve();
      await Promise.resolve();
    });

    const createTab = Array.from(container.querySelectorAll('button'))
      .find((button) => button.getAttribute('aria-label') === '创建新助手' || button.textContent.includes('创建新助手'));
    await act(async () => {
      Simulate.click(createTab);
      await Promise.resolve();
    });

    await act(async () => {
      Simulate.click(container.querySelector('.v3-custom-model-select-trigger[aria-label="部署方式"]'));
    });
    const managedOption = Array.from(document.body.querySelectorAll('.v3-custom-model-select-option'))
      .find((option) => option.getAttribute('aria-label') === '云托管');
    expect(managedOption.disabled).toBe(true);
    expect(document.getElementById(managedOption.getAttribute('aria-describedby')).textContent)
      .toBe('云端虚拟员工创建权益已用完');
    expect(managedOption.textContent).not.toContain('可创建 0/1');
  });

  test('shows an animated loading region until the roster is ready', async () => {
    let resolveBots;
    api.getMyBots.mockImplementation(() => new Promise((resolve) => { resolveBots = resolve; }));
    await act(async () => {
      root.render(<AgentStoreModal onClose={vi.fn()} user={{ uid: 7 }} />);
    });
    expect(container.querySelector('[data-loading-region]').getAttribute('aria-busy')).toBe('true');
    expect(container.querySelector('[role="status"]').textContent).toContain('正在加载助手');
    expect(container.querySelectorAll('[data-loading-kind="agents"] .cc-load-agent-mark')).toHaveLength(1);
    expect(container.querySelectorAll('[data-loading-kind="agents"] .cc-load-agent-dots i')).toHaveLength(3);
    expect(container.querySelector('.cc-loading-label').textContent).toBe('正在加载助手');
    expect(container.textContent).not.toContain('还没有 AI 助手');
    await act(async () => { resolveBots({ bots: [] }); });
    expect(container.querySelector('[data-loading-region]').getAttribute('aria-busy')).toBe('false');
    expect(container.querySelector('.cc-loading-state')).toBeNull();
    expect(container.textContent).toContain('还没有 AI 助手');
  });

  test('renders assistants and each invite code independently of slow invite requests', async () => {
    let resolveInvite;
    api.getMyBots.mockResolvedValue({ bots: [
      { id: 42, display_name: '审查助手', relation: 'owner' },
      { id: 43, display_name: '写作助手', relation: 'owner' },
    ] });
    api.getBotInviteCode.mockImplementation((id) => id === 42
      ? new Promise((resolve) => { resolveInvite = resolve; })
      : Promise.resolve({ code: 'WRITER-CODE' }));
    await act(async () => {
      root.render(<AgentStoreModal onClose={vi.fn()} user={{ uid: 7 }} />);
    });
    expect(container.textContent).toContain('审查助手');
    expect(container.textContent).toContain('WRITER-CODE');
    expect(container.querySelector('.cc-loading-state')).toBeNull();
    const pending = container.querySelector('[aria-label="正在读取邀请码"]');
    expect(pending.disabled).toBe(true);
    expect(container.querySelectorAll('.cc-agent-card-manage')).toHaveLength(2);
    expect(api.generateBotInviteCode).not.toHaveBeenCalled();
    await act(async () => { resolveInvite({ code: 'REVIEW-CODE' }); });
    expect(container.textContent).toContain('REVIEW-CODE');
    expect(container.querySelector('[aria-label="正在读取邀请码"]')).toBeNull();
  });

  test('opens the requested assistant without waiting for its invite code', async () => {
    api.getMyBots.mockResolvedValue({ bots: [{ id: 42, display_name: '审查助手', relation: 'owner' }] });
    api.getBotInviteCode.mockImplementation(() => new Promise(() => {}));
    await act(async () => {
      root.render(<AgentStoreModal initialAgentId={42} onClose={vi.fn()} user={{ uid: 7 }} />);
    });
    expect(container.querySelector('.cc-agent-manage-form')).not.toBeNull();
    expect(container.querySelector('.cc-loading-state')).toBeNull();
  });

  test('retries an invite read failure instead of generating a replacement code', async () => {
    api.getMyBots.mockResolvedValue({ bots: [{ id: 42, display_name: '审查助手', relation: 'owner' }] });
    api.getBotInviteCode.mockRejectedValueOnce(new Error('temporarily unavailable'))
      .mockResolvedValue({ code: 'EXISTING-CODE' });
    await act(async () => {
      root.render(<AgentStoreModal onClose={vi.fn()} user={{ uid: 7 }} />);
    });
    const retry = container.querySelector('[aria-label="重试读取邀请码"]');
    expect(retry).not.toBeNull();
    await act(async () => { Simulate.click(retry); });
    expect(container.textContent).toContain('EXISTING-CODE');
    expect(api.generateBotInviteCode).not.toHaveBeenCalled();
  });

  test('offers to generate an invite code when the bot never had one (404)', async () => {
    api.getMyBots.mockResolvedValue({ bots: [{ id: 42, display_name: 'Reviewer', relation: 'owner' }] });
    // 服务端对“还没有邀请码”返回 404；这不是读取失败，必须是可生成状态。
    api.getBotInviteCode.mockRejectedValue(Object.assign(new Error('invite code not found'), { status: 404 }));
    api.generateBotInviteCode.mockResolvedValue({ code: 'FRESH-CODE' });
    await act(async () => {
      root.render(<AgentStoreModal onClose={vi.fn()} user={{ uid: 7 }} />);
    });
    const generate = container.querySelector('[aria-label="生成邀请码"]');
    expect(generate).not.toBeNull();
    expect(container.querySelector('[aria-label="重试读取邀请码"]')).toBeNull();
    await act(async () => { Simulate.click(generate); });
    expect(api.generateBotInviteCode).toHaveBeenCalledWith(42);
    expect(container.textContent).toContain('FRESH-CODE');
  });

  test('does not let an older roster request replace a newer one', async () => {
    let resolveOldBots;
    api.getMyBots.mockImplementationOnce(() => new Promise((resolve) => { resolveOldBots = resolve; }))
      .mockResolvedValue({ bots: [{ id: 43, display_name: '当前助手', relation: 'owner' }] });
    const onClose = vi.fn();
    await act(async () => {
      root.render(<AgentStoreModal onClose={onClose} user={{ uid: 7 }} />);
    });
    await act(async () => {
      root.render(<AgentStoreModal initialAgentId={999} onClose={onClose} user={{ uid: 7 }} />);
    });
    expect(container.textContent).toContain('当前助手');
    await act(async () => {
      resolveOldBots({ bots: [{ id: 42, display_name: '过期助手', relation: 'owner' }] });
    });
    expect(container.textContent).toContain('当前助手');
    expect(container.textContent).not.toContain('过期助手');
  });

  test('ignores an invite response from an earlier roster refresh', async () => {
    let resolveOldInvite;
    api.getMyBots.mockResolvedValue({ bots: [{ id: 42, display_name: '审查助手', relation: 'owner' }] });
    api.getBotInviteCode.mockImplementationOnce(() => new Promise((resolve) => { resolveOldInvite = resolve; }))
      .mockResolvedValue({ code: 'CURRENT-CODE' });
    const onClose = vi.fn();
    await act(async () => {
      root.render(<AgentStoreModal onClose={onClose} user={{ uid: 7 }} />);
    });
    await act(async () => {
      root.render(<AgentStoreModal initialAgentId={999} onClose={onClose} user={{ uid: 7 }} />);
    });
    expect(container.textContent).toContain('CURRENT-CODE');
    await act(async () => { resolveOldInvite({ code: 'OLD-CODE' }); });
    expect(container.textContent).toContain('CURRENT-CODE');
    expect(container.textContent).not.toContain('OLD-CODE');
  });

  test('offers retry after a roster failure without claiming the roster is empty', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      api.getMyBots.mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue({ bots: [] });
      await act(async () => {
        root.render(<AgentStoreModal onClose={vi.fn()} user={{ uid: 7 }} />);
      });
      expect(container.textContent).toContain('助手列表暂时加载失败');
      expect(container.textContent).not.toContain('还没有 AI 助手');
      await act(async () => { Simulate.click(container.querySelector('.cc-agent-hub-load-error button')); });
      expect(container.textContent).toContain('还没有 AI 助手');
      expect(container.textContent).not.toContain('加载失败');
    } finally {
      errorLog.mockRestore();
    }
  });

  test('renders the assistant roster without waiting for cloud reconciliation', async () => {
    let resolveCloudWorkers;
    api.getMyBots.mockResolvedValue({
      bots: [{
        id: 92,
        uid: 92,
        tenant_name: 'tenant-a',
        username: 'bot-cloud-1',
        display_name: '云端审查助手',
        relation: 'owner',
        is_owner: true,
        is_online: true,
        visibility: 'public',
      }],
    });
    api.getCloudWorkers.mockImplementation(() => new Promise((resolve) => {
      resolveCloudWorkers = resolve;
    }));

    await act(async () => {
      root.render(React.createElement(AgentStoreModal, {
        onClose: vi.fn(),
        user: { uid: 7 },
      }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.textContent).toContain('云端审查助手');
    expect(container.textContent).not.toContain('加载中...');
    expect(container.textContent).not.toContain('版本 1.4.8');

    await act(async () => {
      resolveCloudWorkers({
        quota: { enabled: true, total: 3, used: 1, remaining: 2 },
        workers: [{
          tenant_name: 'tenant-a',
          cloud_status: 'running',
          app_version: '1.4.8',
          cloud_version: '1.4.7',
        }],
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.textContent).toContain('版本 1.4.8');
  });

  test('shows the trial expiry payment and retention notice from the cloud API', async () => {
    const notice = '试用已到期，请在套餐页付费继续使用。数据预计保留至 2026-09-12 07:52 UTC ，之后将释放实例并删除数据。';
    api.getMyBots.mockResolvedValue({ bots: [{ id: 92, uid: 92, tenant_name: 'tenant-trial', username: 'trial-worker', display_name: '试用员工', is_owner: true, relation: 'owner' }] });
    api.getCloudWorkers.mockResolvedValue({
      quota: { enabled: true, total: 1, used: 1, remaining: 0 },
      workers: [{ uid: 92, tenant_name: 'tenant-trial', cloud_status: 'shelve', trial_notice: notice }],
    });
    await act(async () => {
      root.render(React.createElement(AgentStoreModal, { onClose: vi.fn(), user: { uid: 7 } }));
      await Promise.resolve(); await Promise.resolve();
    });
    await act(async () => {
      Simulate.click(container.querySelector('.cc-agent-cloud-manage-entry'));
      await Promise.resolve();
    });
    expect(container.querySelector('.cc-cloud-worker').textContent).toContain(notice);
    const reset = Array.from(container.querySelectorAll('.cc-cloud-worker button')).find(b => b.textContent.trim() === '重置');
    expect(reset.disabled).toBe(true);
  });

  test('creates a cloud worker from the managed panel and shows it without a reload', async () => {
    // The roster starts empty and only reports the new worker once the create
    // call has happened — mirroring the real backend ordering.
    const newWorker = {
      id: 93, uid: 93, tenant_name: 'tenant-new', username: 'bot-cloud-new',
      display_name: '云端审查助手', relation: 'owner', is_owner: true,
    };
    api.getMyBots.mockImplementation(() => Promise.resolve({
      bots: api.createCloudWorker.mock.calls.length > 0 ? [newWorker] : [],
    }));
    api.getCloudWorkers.mockImplementation(() => Promise.resolve({
      quota: { enabled: true, total: 3, used: 1, remaining: 2 },
      workers: api.createCloudWorker.mock.calls.length > 0
        ? [{ uid: 93, tenant_name: 'tenant-new', status: 'creating', runtime_status: 'not_connected' }]
        : [],
    }));
    api.createCloudWorker.mockResolvedValue({ uid: 93, tenant_name: 'tenant-new', runtime_status: 'not_connected' });

    await act(async () => {
      root.render(React.createElement(AgentStoreModal, {
        onClose: vi.fn(),
        user: { uid: 7 },
      }));
      await Promise.resolve();
      await Promise.resolve();
    });

    const createTab = Array.from(container.querySelectorAll('button'))
      .find((button) => button.getAttribute('aria-label') === '创建新助手' || button.textContent.includes('创建新助手'));
    await act(async () => {
      Simulate.click(createTab);
    });

    await selectManagedHosting();

    expect(container.querySelector('.cc-cloud-worker')).toBeNull();

    const input = container.querySelector('.cc-cloud-create-card input');
    await act(async () => {
      Simulate.change(input, { target: { value: '云端审查助手' } });
    });
    const createBtn = Array.from(container.querySelectorAll('button'))
      .find((button) => button.textContent.includes('创建云托管员工'));
    await act(async () => {
      Simulate.click(createBtn);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(api.createCloudWorker).toHaveBeenCalledTimes(1);
    expect(api.createCloudWorker).toHaveBeenCalledWith(expect.objectContaining({ display_name: '云端审查助手' }));
    // The freshly created worker is listed immediately (no manual reload).
    const workerRow = container.querySelector('.cc-cloud-worker');
    expect(workerRow).not.toBeNull();
    expect(workerRow.textContent).toContain('云端审查助手');
    // A worker created seconds ago is still starting: it has no container facts
    // yet, so the panel must say "启动中" instead of the red "实例不存在" or the
    // ambiguous "未连接" it used to show for the whole provision window.
    expect(workerRow.textContent).toContain('启动中');
  });

  test.each([
    ['connected', '已连接'],
    ['not_connected', '未连接，等待上线'],
    [undefined, '暂未确认'],
  ])('refreshes cloud runtime %s through the assistant roster into the managed panel', async (runtime_status, label) => {
    api.getMyBots.mockResolvedValue({
      bots: [{
        id: 92,
        uid: 92,
        tenant_name: 'tenant-a',
        username: 'bot-cloud-1',
        display_name: '云端审查助手',
        relation: 'owner',
        is_owner: true,
      }],
    });
    const quota = { enabled: true, total: 3, used: 1, remaining: 2 };
    api.getCloudWorkers
      .mockResolvedValueOnce({
        quota,
        workers: [{ tenant_name: 'tenant-a', status: 'unknown' }],
      })
      .mockResolvedValueOnce({
        quota,
        workers: [{
          tenant_name: 'tenant-a',
          cloud_status: 'running',
          cloud_version: '1.4.8',
          cloud_image_id: '79f5b7f4-c06e-4f97-90fa-d69566f23d63',
          runtime_status,
        }],
      });

    await act(async () => {
      root.render(React.createElement(AgentStoreModal, {
        onClose: vi.fn(),
        user: { uid: 7 },
      }));
      await Promise.resolve();
      await Promise.resolve();
    });

    const createTab = Array.from(container.querySelectorAll('button'))
      .find((button) => button.getAttribute('aria-label') === '创建新助手' || button.textContent.includes('创建新助手'));
    await act(async () => Simulate.click(createTab));
    await selectManagedHosting();

    expect(api.getCloudWorkers).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain(`员工连接 ${label}`);
    expect(container.textContent).toContain('运行中');
    expect(container.textContent).toContain('基础镜像 1.4.8');
    expect(container.textContent).not.toContain('状态同步中');
  });

  test('opens the cloud manage view from the hub and returns to the roster', async () => {
    api.getMyBots.mockResolvedValue({
      bots: [{
        id: 92,
        uid: 92,
        tenant_name: 'tenant-a',
        username: 'bot-cloud-1',
        display_name: '云端审查助手',
        relation: 'owner',
        is_owner: true,
        visibility: 'public',
      }],
    });
    api.getCloudWorkers.mockResolvedValue({
      quota: { enabled: true, total: 3, used: 1, remaining: 2 },
      workers: [{
        tenant_name: 'tenant-a',
        status: 'running',
        app_version: '1.5.3',
        cloud_version: '1.5.0',
        image_id: '79f5b7f4-c06e-4f97-90fa-d69566f23d63',
      }],
    });

    await act(async () => {
      root.render(React.createElement(AgentStoreModal, {
        onClose: vi.fn(),
        user: { uid: 7 },
      }));
      await Promise.resolve();
      await Promise.resolve();
    });

    // hub 列表里有云托管管理入口（云员工独有）
    const entry = Array.from(container.querySelectorAll('button'))
      .find((b) => b.textContent.includes('云托管管理'));
    expect(entry).toBeTruthy();

    await act(async () => {
      Simulate.click(entry);
      await Promise.resolve();
    });

    // 云托管管理视图：创建权益 + 员工管理，无部署方式 radio
    expect(container.textContent).toContain('云托管创建权益');
    expect(container.textContent).toContain('云端审查助手');
    expect(container.textContent).toContain('运行中');
    const cloudBotCard = Array.from(container.querySelectorAll('.cc-cloud-worker'))
      .find((card) => card.textContent.includes('云端审查助手'));
    expect(cloudBotCard?.textContent).toContain('版本 1.5.3');
    expect(cloudBotCard?.textContent).not.toContain('版本 1.5.0');
    expect(container.querySelector('.cc-agent-hosting')).toBeNull();
    const back = Array.from(container.querySelectorAll('button'))
      .find((b) => b.textContent.includes('返回助手列表'));
    expect(back).toBeTruthy();

    await act(async () => {
      Simulate.click(back);
      await Promise.resolve();
    });

    // 回到助手列表
    expect(Array.from(container.querySelectorAll('button'))
      .some((b) => b.textContent.includes('云托管管理'))).toBe(true);
  });

  test('maps cloud worker create errors to categorized messages', async () => {
    api.getMyBots.mockResolvedValue({ bots: [] });
    api.getCloudWorkers.mockResolvedValue({
      quota: { enabled: true, total: 3, used: 1, remaining: 2 },
      workers: [],
    });
    const err = new Error('cloud worker creation quota exhausted');
    err.data = { code: 'cloud_worker_quota_exhausted' };
    api.createCloudWorker.mockRejectedValue(err);

    await act(async () => {
      root.render(React.createElement(AgentStoreModal, {
        onClose: vi.fn(),
        user: { uid: 7 },
      }));
      await Promise.resolve();
      await Promise.resolve();
    });

    const createTab = Array.from(container.querySelectorAll('button'))
      .find((button) => button.getAttribute('aria-label') === '创建新助手' || button.textContent.includes('创建新助手'));
    await act(async () => {
      Simulate.click(createTab);
    });
    await selectManagedHosting();

    const input = container.querySelector('.cc-cloud-create-card input');
    await act(async () => {
      Simulate.change(input, { target: { value: '云端审查助手' } });
    });
    const createBtn = Array.from(container.querySelectorAll('button'))
      .find((button) => button.textContent.includes('创建云托管员工'));
    await act(async () => {
      Simulate.click(createBtn);
      await Promise.resolve();
      await Promise.resolve();
    });

    // 配额不足 → 分类提示；不暴露后端原始错误
    expect(container.querySelector('.cc-cloud-create-error')).toBeTruthy();
    expect(container.querySelector('.cc-cloud-create-error').textContent).toContain('云端虚拟员工配额已用完');
    expect(container.querySelector('.cc-cloud-create-error').textContent).not.toContain('quota exhausted');
  });

  test('keeps the SkillHub entry available when the capability count cannot load', async () => {
    api.getBotDefinitionSkills.mockRejectedValue(new Error('读取失败'));
    api.getMyBots.mockResolvedValue({
      bots: [{
        id: 42,
        uid: 42,
        username: 'dev-agent',
        display_name: 'Dev Agent',
        relation: 'owner',
        is_owner: true,
        visibility: 'public',
      }],
    });

    await act(async () => {
      root.render(React.createElement(AgentStoreModal, {
        initialAgentId: 42,
        onClose: vi.fn(),
        user: { uid: 7 },
      }));
      await Promise.resolve();
      await Promise.resolve();
    });
    const behaviorTrigger = Array.from(container.querySelectorAll('.cc-agent-manage-section-trigger'))
      .find((button) => button.textContent.includes('行为与能力'));
    await act(async () => {
      Simulate.click(behaviorTrigger);
      await Promise.resolve();
      await Promise.resolve();
    });
    const summary = container.querySelector('.cc-agent-capability-summary');
    expect(summary?.textContent).toContain('暂时无法读取能力数量');
    expect(summary?.querySelector('.cc-agent-open-skillhub')).not.toBeNull();
  });
});
