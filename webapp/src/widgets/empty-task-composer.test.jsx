import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';

vi.mock('../api', () => ({
  resolveMediaURL: url => url,
  api: {
    getAgents: vi.fn(),
    getMyBots: vi.fn(),
    getGroups: vi.fn(),
    getMessages: vi.fn(),
    sendMessage: vi.fn(),
    disbandGroup: vi.fn(),
    uploadFile: vi.fn(),
    createMobileUploadSession: vi.fn(),
    getMobileUploadSession: vi.fn(),
  },
}));

import { api } from '../api';
import {
  createComposerDraftStore,
  writeComposerTaskContextDraft,
} from '../utils/composer-draft-storage';
import EmptyTaskComposer from './empty-task-composer';
import { readLastTaskAgent, rememberLastTaskAgent } from '../utils/agent-task-topic';

const agents = [
  {
    uid: 21,
    username: 'code-agent',
    display_name: '代码审查助手',
    topic_id: 'p2p_1_21',
    is_bot: true,
  },
  {
    uid: 22,
    username: 'ops-agent',
    display_name: '运营数据助手',
    topic_id: 'p2p_1_22',
    is_bot: true,
  },
];

function createDraftWithPhoneUpload(sessionId) {
  const store = createComposerDraftStore('7');
  store.setPhoneUploadSession('new-task', { session_id: sessionId });
  store.persist();
  return store;
}

describe('EmptyTaskComposer', () => {
  let container;
  let root;

  beforeEach(() => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    api.getAgents.mockReset().mockResolvedValue({ agents });
    api.getMyBots.mockReset().mockResolvedValue({ bots: [] });
    api.getGroups.mockReset().mockResolvedValue({ groups: [] });
    api.getMessages.mockReset().mockResolvedValue({ messages: [] });
    api.sendMessage.mockReset().mockResolvedValue({ seq_id: 101 });
    api.disbandGroup.mockReset().mockResolvedValue({});
    api.uploadFile.mockReset();
    api.createMobileUploadSession.mockReset();
    api.getMobileUploadSession.mockReset();
    localStorage.clear();
    sessionStorage.clear();

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    vi.clearAllTimers();
    vi.useRealTimers();
    container.remove();
    localStorage.clear();
    sessionStorage.clear();
    vi.clearAllMocks();
  });

  async function mountComposer(extraProps = {}) {
    const onResolveAgentTopic = extraProps.onResolveAgentTopic || vi.fn().mockResolvedValue({ topicId: 'p2p_1_21' });
    const onActivateTopic = extraProps.onActivateTopic || vi.fn().mockResolvedValue(undefined);

    await act(async () => {
      root.render(
        <EmptyTaskComposer
          userId="7"
          onResolveAgentTopic={onResolveAgentTopic}
          onActivateTopic={onActivateTopic}
          {...extraProps}
        />,
      );
      await flushPromises();
    });

    return { onResolveAgentTopic, onActivateTopic };
  }

  async function openPhoneUpload() {
    await act(async () => { container.querySelector('button.v3-composer-plus').click(); });
    const button = container.querySelector('.v3-attachment-menu.is-open button[aria-label="手机扫码上传"]');
    await act(async () => { button.click(); await flushPromises(); });
    expect(container.querySelector('.v3-attachment-menu.is-open')).toBeNull();
    return document.querySelector('[role="dialog"][aria-label="手机扫码上传"]');
  }

  it.each([
    [Object.assign(new Error('invalid credentials'), { status: 401 }), '登录验证未通过，请重新登录。'],
    [new Error('unauthorized'), '登录验证未通过，请重新登录。'],
    [Object.assign(new Error('当前账号无访问权限'), { status: 403 }), '当前账号无访问权限'],
    [new Error('暂时无法连接服务，请稍后重试'), '暂时无法连接服务，请稍后重试'],
  ])('shows an actionable roster failure without confusing authentication and other errors', async (error, message) => {
    api.getAgents.mockRejectedValueOnce(error);
    await mountComposer();
    const notice = container.querySelector('.v3-composer-agent-error');
    expect(notice.querySelector('span').textContent).toBe(message);
    expect(notice.getAttribute('role')).toBe('status');
    expect(notice.querySelector('svg').getAttribute('aria-hidden')).toBe('true');

    const retry = notice.querySelector('button');
    if (retry) {
      let finishRetry;
      api.getAgents.mockReturnValueOnce(new Promise(resolve => { finishRetry = resolve; }));
      retry.focus();
      await act(async () => { retry.click(); });
      expect(container.querySelector('.cc-composer-agent-retry')).toBe(retry);
      expect(document.activeElement).toBe(retry);
      expect(retry.getAttribute('aria-busy')).toBe('true');
      expect(retry.textContent).toBe('重试中');
      await act(async () => { retry.click(); });
      expect(api.getAgents).toHaveBeenCalledTimes(2);
      await act(async () => { finishRetry({ agents }); await flushPromises(); });
    } else {
      await act(async () => { window.dispatchEvent(new Event('cc:data-changed')); await flushPromises(); });
    }
    expect(container.querySelector('.v3-composer-agent-error')).toBeNull();
  });

  it('switches the Qingjian task recipient without losing the draft or device action', async () => {
    const device = vi.fn();
    const onSelectedAgentChange = vi.fn();
    const { onResolveAgentTopic } = await mountComposer({
      tide: true, modelInfo: { control: <span>模型</span>, device }, onSelectedAgentChange,
    });
    const input = container.querySelector('textarea');
    await typeInto(input, '用刚才的想法做个小游戏');
    const trigger = container.querySelector('.tide-device');
    await act(async () => trigger.click());
    const options = document.querySelectorAll('.tide-agent-popup [aria-pressed]');
    expect(options).toHaveLength(2);
    await act(async () => options[1].click());
    expect(onSelectedAgentChange).toHaveBeenLastCalledWith(agents[1]);
    expect(trigger.textContent).toContain(agents[1].display_name);
    expect(input.value).toBe('用刚才的想法做个小游戏');
    await act(async () => trigger.click());
    await act(async () => document.querySelector('.tide-agent-devices').click());
    expect(device).toHaveBeenCalledOnce();
    await pressEnter(input);
    expect(onResolveAgentTopic).toHaveBeenCalledWith(agents[1], { text: '用刚才的想法做个小游戏', attachments: [] });
  });

  it('shows the add-assistant entry after a successful empty roster', async () => {
    api.getAgents.mockResolvedValueOnce({ agents: [] });
    const openAddAssistant = vi.fn();
    window.addEventListener('cc:open-add-assistant', openAddAssistant, { once: true });
    await mountComposer();
    const action = container.querySelector('.cc-new-task-agent-empty-action');
    expect(action?.textContent).toBe('添加助手');
    await act(async () => action.click());
    expect(openAddAssistant).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])('consolidates upload authentication failures and preserves the draft (roster failure: %s)', async (rosterFailed) => {
    const unauthorized = Object.assign(new Error('unauthorized'), { status: 401 });
    if (rosterFailed) api.getAgents.mockRejectedValueOnce(unauthorized);
    const store = createComposerDraftStore('authentication-failure');
    api.uploadFile.mockResolvedValueOnce({ file_key: 'first.pdf', name: 'first.pdf', url: '/uploads/first.pdf', size: 4 });
    api.uploadFile.mockRejectedValueOnce(unauthorized);
    await mountComposer({ composerDraftStore: store });
    await typeInto(container.querySelector('textarea'), '保留我的草稿');
    const fileInput = container.querySelector('input[type="file"]');
    Object.defineProperty(fileInput, 'files', { configurable: true, value: ['first', 'second', 'third'].map(name => new File(['data'], `${name}.pdf`, { type: 'application/pdf' })) });
    await act(async () => { Simulate.change(fileInput); await flushPromises(20); });

    expect(api.uploadFile).toHaveBeenCalledTimes(2);
    expect(container.querySelectorAll('.v3-composer-notices [role="status"]')).toHaveLength(1);
    expect(container.querySelector('.v3-composer-agent-error').textContent).toBe('登录验证未通过，请重新登录后重试上传。');
    expect(container.textContent).not.toContain('unauthorized');
    expect(container.querySelector('textarea').value).toBe('保留我的草稿');
    expect(store.getAttachmentDraft('new-task')).toEqual([expect.objectContaining({ name: 'first.pdf' })]);

    await act(async () => { window.dispatchEvent(new Event('cc:data-changed')); await flushPromises(); });
    expect(container.querySelector('.v3-composer-agent-error').textContent).toBe('登录验证未通过，请重新登录后重试上传。');
    api.uploadFile.mockResolvedValueOnce({ file_key: 'second.pdf', name: 'second.pdf', url: '/uploads/second.pdf', size: 4 });
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [new File(['data'], 'second.pdf', { type: 'application/pdf' })] });
    await act(async () => { Simulate.change(fileInput); await flushPromises(20); });
    expect(store.getAttachmentDraft('new-task')).toHaveLength(2);
    expect(container.textContent).not.toContain('登录验证未通过');
  });

  it.each(['roster-first', 'initial-agent-first'])(
    'preserves an upload 401 when delayed initial agent synchronization completes (%s)',
    async (order) => {
      let resolveAgents;
      api.getAgents.mockReturnValueOnce(new Promise(resolve => { resolveAgents = resolve; }));
      api.uploadFile.mockRejectedValueOnce(Object.assign(new Error('unauthorized'), { status: 401 }));
      const composerDraftStore = createComposerDraftStore(`delayed-agents-${order}`);
      const callbacks = await mountComposer({ composerDraftStore });
      await typeInto(container.querySelector('textarea'), '等待助手时输入的草稿');
      const fileInput = container.querySelector('input[type="file"]');
      Object.defineProperty(fileInput, 'files', {
        configurable: true,
        value: ['first', 'second'].map(name => new File(['data'], `${name}.pdf`, { type: 'application/pdf' })),
      });
      await act(async () => { Simulate.change(fileInput); await flushPromises(20); });

      const expectUploadFailure = () => {
        expect(container.querySelector('.v3-composer-agent-error')?.textContent)
          .toBe('登录验证未通过，请重新登录后重试上传。');
        expect(container.querySelectorAll('.v3-composer-notices [role="status"]')).toHaveLength(1);
        expect(container.querySelector('textarea').value).toBe('等待助手时输入的草稿');
        expect(api.uploadFile).toHaveBeenCalledTimes(1);
      };
      expectUploadFailure();
      const finishRoster = async () => {
        await act(async () => { resolveAgents({ agents }); await flushPromises(); });
      };
      const syncInitialAgent = () => mountComposer({ composerDraftStore, ...callbacks, initialAgent: agents[0] });
      const updates = order === 'roster-first'
        ? [finishRoster, syncInitialAgent] : [syncInitialAgent, finishRoster];
      for (const update of updates) {
        await update();
        expectUploadFailure();
      }

      api.uploadFile.mockResolvedValueOnce({ file_key: 'first.pdf', name: 'first.pdf', url: '/uploads/first.pdf', size: 4 });
      Object.defineProperty(fileInput, 'files', {
        configurable: true,
        value: [new File(['data'], 'first.pdf', { type: 'application/pdf' })],
      });
      await act(async () => { Simulate.change(fileInput); await flushPromises(20); });
      expect(container.querySelector('.v3-composer-agent-error')).toBeNull();
      expect(composerDraftStore.getAttachmentDraft('new-task')).toEqual([expect.objectContaining({ name: 'first.pdf' })]);
      expect(container.querySelector('textarea').value).toBe('等待助手时输入的草稿');
    },
  );

  it('renders a real textarea and opens a single multi-file picker from the plus menu', async () => {
    await mountComposer();

    const composer = container.querySelector('.v3-composer[aria-label="新任务输入栏"]');
    const box = composer.querySelector('.v3-composer-box');
    const row = box.querySelector('.v3-composer-row');
    const textarea = row.querySelector('textarea.v3-composer-input');

    expect(composer.classList.contains('cc-empty-composer-wrap')).toBe(true);
    expect(textarea).not.toBeNull();
    expect(textarea.placeholder).toBe('输入指令，我帮您完成');

    await act(async () => {
      Simulate.click(row.querySelector('button.v3-composer-plus'));
    });

    const menu = row.querySelector('.v3-attachment-menu.is-open');
    expect(menu).not.toBeNull();
    const buttons = [...menu.querySelectorAll('button')];
    expect(buttons.map(button => button.textContent)).toEqual(['上传文件或图片', '从工作台选择', '手机扫码上传']);

    const inputs = container.querySelectorAll('input[type="file"]');
    expect(inputs).toHaveLength(1);
    expect(inputs[0].multiple).toBe(true);
    expect(inputs[0].hasAttribute('accept')).toBe(false);
    const openPicker = vi.fn();
    inputs[0].addEventListener('click', openPicker);
    await act(async () => { Simulate.click(buttons[0]); });
    expect(openPicker).toHaveBeenCalledTimes(1);
    expect(row.querySelector('.v3-attachment-menu.is-open')).toBeNull();
    expect(api.createMobileUploadSession).not.toHaveBeenCalled();
    expect(api.getMobileUploadSession).not.toHaveBeenCalled();
  });

  it('infers each attachment type in a mixed selection and sends the files in order', async () => {
    const composerDraftStore = createComposerDraftStore('mixed-upload');
    const image = new File(['photo'], 'photo', { type: 'image/jpeg' });
    const pdf = new File(['document'], 'brief.pdf', { type: 'application/pdf' });
    const screenshot = new File(['screenshot'], 'screen.PNG');
    api.uploadFile.mockImplementation(async file => ({
      file_key: file.name, url: `/uploads/${file.name}`, name: file.name, size: file.size,
    }));
    await mountComposer({ composerDraftStore });
    const fileInput = container.querySelector('input[type="file"]');
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [image, pdf, screenshot] });
    await act(async () => {
      Simulate.change(fileInput);
      await flushPromises();
    });

    expect(api.uploadFile.mock.calls).toEqual([[image, 'image'], [pdf, 'file'], [screenshot, 'image']]);
    const attachments = composerDraftStore.getAttachmentDraft('new-task');
    expect(attachments).toMatchObject([
      { type: 'image', name: 'photo', content: { payload: { mime_type: 'image/jpeg' } } },
      { type: 'file', name: 'brief.pdf' },
      { type: 'image', name: 'screen.PNG' },
    ]);
    expect(container.querySelectorAll('.v3-composer-attachment-preview')).toHaveLength(2);
    expect(container.querySelector('.v3-composer-attachment-chip.is-file').textContent).toContain('brief.pdf');
    await pressEnter(container.querySelector('textarea'));
    expect(api.sendMessage).toHaveBeenCalledWith('p2p_1_21', expect.objectContaining({
      content_blocks: attachments.map(attachment => attachment.content),
    }));
  });

  it('restores an unsent new-task draft from the shared store after remounting', async () => {
    const composerDraftStore = {
      inputDrafts: new Map(),
      structuredMentionDrafts: new Map(),
      attachmentDrafts: new Map(),
      persist: vi.fn(),
    };

    await mountComposer({ composerDraftStore, draftKey: 'new-task' });
    const textarea = container.querySelector('textarea.v3-composer-input');
    await typeInto(textarea, '保留这条尚未建立会话的草稿');

    expect(composerDraftStore.inputDrafts.get('new-task'))
      .toBe('保留这条尚未建立会话的草稿');
    expect(composerDraftStore.persist).toHaveBeenCalled();

    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await mountComposer({ composerDraftStore, draftKey: 'new-task' });

    expect(container.querySelector('textarea.v3-composer-input').value)
      .toBe('保留这条尚未建立会话的草稿');
  });

  it('persists uploaded attachments through the shared draft store interface', async () => {
    const inputDrafts = new Map();
    const attachmentDrafts = new Map();
    const composerDraftStore = {
      getInputDraft: vi.fn((key) => inputDrafts.get(key) || ''),
      setInputDraft: vi.fn((key, value) => {
        if (value) inputDrafts.set(key, value);
        else inputDrafts.delete(key);
      }),
      getAttachmentDraft: vi.fn((key) => attachmentDrafts.get(key) || []),
      setAttachmentDraft: vi.fn((key, value) => {
        if (value.length > 0) attachmentDrafts.set(key, value);
        else attachmentDrafts.delete(key);
      }),
      persist: vi.fn(),
    };
    const file = new File(['draft attachment'], 'brief.pdf', { type: 'application/pdf' });
    api.uploadFile.mockResolvedValueOnce({
      file_key: 'brief.pdf',
      url: '/uploads/files/brief.pdf',
      name: 'brief.pdf',
      size: file.size,
      mime_type: 'application/pdf',
    });

    await mountComposer({ composerDraftStore });
    await act(async () => {
      Simulate.click(container.querySelector('button.v3-composer-plus'));
    });
    const fileInput = container.querySelector('input[type="file"]');
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] });
    await act(async () => {
      Simulate.change(fileInput);
      await flushPromises();
    });

    expect(composerDraftStore.setAttachmentDraft).toHaveBeenCalledWith(
      'new-task',
      [expect.objectContaining({ type: 'file', name: 'brief.pdf' })],
    );
    expect(attachmentDrafts.get('new-task')).toEqual([
      expect.objectContaining({
        type: 'file',
        name: 'brief.pdf',
        content: expect.objectContaining({
          payload: expect.objectContaining({ file_key: 'brief.pdf' }),
        }),
      }),
    ]);
    expect(composerDraftStore.persist).toHaveBeenCalled();
  });

  it('clears the draft even when the composer blurs mid-flight', async () => {
    const composerDraftStore = createComposerDraftStore('midflight-blur');
    let resolveSend;
    api.sendMessage.mockReturnValueOnce(new Promise((resolve) => {
      resolveSend = resolve;
    }));

    await mountComposer({ composerDraftStore, initialAgent: agents[0] });
    const ta = container.querySelector('textarea.v3-composer-input');
    await typeInto(ta, '发送后应清除（失焦场景）');
    await pressEnter(ta);
    await vi.waitFor(() => expect(api.sendMessage).toHaveBeenCalledTimes(1));

    // 真实浏览器在提交时禁用输入框并触发失焦；这次失焦 flush 不得记为
    // payload 变更，否则发送后的清除会被跳过、已发送内容残留为草稿。
    await act(async () => {
      Simulate.blur(ta);
      await flushPromises();
    });

    await act(async () => {
      resolveSend({ seq_id: 130 });
      await flushPromises();
    });

    expect(composerDraftStore.getInputDraft('new-task')).toBe('');
    expect(sessionStorage.getItem('catsco_composer_drafts:v1:midflight-blur')).toBeNull();
    expect(localStorage.getItem('catsco_composer_drafts:v1:midflight-blur')).toBeNull();
  });

  it('keeps the draft cleared when a late blur fires after the send', async () => {
    const composerDraftStore = createComposerDraftStore('post-send-blur');
    const onResolveAgentTopic = vi.fn().mockResolvedValue({ topicId: 'p2p_1_21' });

    await mountComposer({
      composerDraftStore,
      initialAgent: agents[0],
      onResolveAgentTopic,
    });
    const ta = container.querySelector('textarea.v3-composer-input');
    await typeInto(ta, '发送后迟到的失焦不得复活草稿');
    await pressEnter(ta);
    await vi.waitFor(() => expect(onResolveAgentTopic).toHaveBeenCalledTimes(1));

    await act(async () => {
      Simulate.blur(ta);
      await flushPromises();
    });

    expect(composerDraftStore.getInputDraft('new-task')).toBe('');
    expect(sessionStorage.getItem('catsco_composer_drafts:v1:post-send-blur')).toBeNull();
    expect(localStorage.getItem('catsco_composer_drafts:v1:post-send-blur')).toBeNull();
  });

  it('persists removing a restored attachment across a fresh context', async () => {
    const composerDraftStore = createComposerDraftStore('attachment-removal-context');
    const attachment = {
      type: 'file',
      name: 'brief.pdf',
      content: {
        type: 'file',
        payload: { file_key: 'brief.pdf', url: '/uploads/brief.pdf', name: 'brief.pdf' },
      },
    };
    composerDraftStore.setAttachmentDraft('new-task', [attachment]);
    composerDraftStore.persist();

    await mountComposer({ composerDraftStore });
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="移除附件：brief.pdf"]'));
      await flushPromises();
    });

    // A new SkillHub document cannot see the old sessionStorage copy.
    sessionStorage.clear();
    const freshContext = createComposerDraftStore('attachment-removal-context');
    expect(freshContext.getAttachmentDraft('new-task')).toEqual([]);
  });

  it('keeps a phone-uploaded attachment removed when the session poll re-lists it', async () => {
    const attachmentDrafts = new Map();
    const phoneUploadSessions = new Map();
    const composerDraftStore = {
      inputDrafts: new Map(),
      structuredMentionDrafts: new Map(),
      attachmentDrafts,
      phoneUploadSessions,
      persist: vi.fn(),
    };
    const phoneFile = {
      file_key: 'phone-brief.pdf',
      url: '/uploads/files/phone-brief.pdf',
      name: 'phone-brief.pdf',
      size: 2048,
      type: 'file',
      mime_type: 'application/pdf',
    };
    attachmentDrafts.set('new-task', [{
      type: 'file',
      name: 'phone-brief.pdf',
      size: 2048,
      content: {
        type: 'file',
        payload: {
          file_key: 'phone-brief.pdf',
          url: '/uploads/files/phone-brief.pdf',
          name: 'phone-brief.pdf',
        },
      },
    }]);
    phoneUploadSessions.set('new-task', { session_id: 'draft-upload' });
    api.getMobileUploadSession.mockResolvedValue({
      session_id: 'draft-upload',
      files: [phoneFile],
    });

    await mountComposer({ composerDraftStore });
    await vi.waitFor(() => expect(api.getMobileUploadSession).toHaveBeenCalledWith('draft-upload'));

    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="移除附件：phone-brief.pdf"]'));
      await flushPromises();
    });
    expect(attachmentDrafts.get('new-task') ?? []).toEqual([]);

    // The still-alive server session keeps listing the removed file; the next
    // poll tick must not re-attach it.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
      await flushPromises();
    });

    expect(attachmentDrafts.get('new-task') ?? []).toEqual([]);
    expect(container.querySelector('[aria-label="移除附件：phone-brief.pdf"]')).toBeNull();
  });

  it('keeps a removed phone attachment removed after a fresh document restores the draft', async () => {
    const composerDraftStore = createComposerDraftStore('removal-handoff');
    composerDraftStore.setAttachmentDraft('new-task', [{
      type: 'file',
      name: 'phone-brief.pdf',
      size: 2048,
      content: {
        type: 'file',
        payload: {
          file_key: 'phone-brief.pdf',
          url: '/uploads/files/phone-brief.pdf',
          name: 'phone-brief.pdf',
        },
      },
    }]);
    composerDraftStore.setPhoneUploadSession('new-task', { session_id: 'draft-upload' });
    composerDraftStore.persist();
    api.getMobileUploadSession.mockResolvedValue({
      session_id: 'draft-upload',
      files: [{
        file_key: 'phone-brief.pdf',
        url: '/uploads/files/phone-brief.pdf',
        name: 'phone-brief.pdf',
        size: 2048,
        type: 'file',
        mime_type: 'application/pdf',
      }],
    });

    await mountComposer({ composerDraftStore });
    await vi.waitFor(() => expect(api.getMobileUploadSession).toHaveBeenCalledWith('draft-upload'));
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="移除附件：phone-brief.pdf"]'));
      await flushPromises();
    });
    expect(composerDraftStore.getAttachmentDraft('new-task')).toEqual([]);

    // A fresh SkillHub document rebuilds the store from persisted storage; the
    // ignored file key must survive the handoff so the poll cannot re-attach.
    sessionStorage.clear();
    const freshContext = createComposerDraftStore('removal-handoff');
    expect(freshContext.getPhoneUploadSession('new-task').ignored_file_keys)
      .toEqual(['phone-brief.pdf']);

    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await mountComposer({ composerDraftStore: freshContext });
    await vi.waitFor(() => expect(api.getMobileUploadSession).toHaveBeenCalledWith('draft-upload'));
    await flushPromises();

    expect(freshContext.getAttachmentDraft('new-task')).toEqual([]);
    expect(container.querySelector('[aria-label="移除附件：phone-brief.pdf"]')).toBeNull();
  });

  it('announces each upload batch without adding a duplicate banner above the attachment previews', async () => {
    api.uploadFile.mockImplementation(async (file) => ({
      file_key: file.name, url: `/uploads/files/${file.name}`,
      name: file.name, size: file.size, mime_type: file.type,
    }));
    await mountComposer();
    const fileInput = container.querySelector('input[type="file"]');
    const upload = async (names) => {
      Object.defineProperty(fileInput, 'files', { configurable: true,
        value: names.map((name) => new File(['document'], name, { type: 'application/pdf' })),
      });
      await act(async () => {
        Simulate.change(fileInput);
        await flushPromises();
      });
    };
    await upload(['first.pdf', 'second.pdf']);
    expect(container.querySelector('.v3-attachment-notice')).toBeNull();
    expect(container.querySelector('.v3-composer-notices .oc-visually-hidden[role="status"]').textContent)
      .toContain('本次已添加 2 个附件');
    await upload(['third.pdf']);
    expect(container.querySelectorAll('.v3-composer-attachment-chip')).toHaveLength(3);
    expect(container.querySelector('.v3-attachment-notice')).toBeNull();
    expect(container.querySelector('.v3-composer-notices .oc-visually-hidden[role="status"]').textContent)
      .toContain('本次已添加 1 个附件');
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="移除附件：third.pdf"]'));
    });
    expect(container.querySelectorAll('.v3-composer-attachment-chip')).toHaveLength(2);
    expect(container.querySelector('.v3-attachment-notice')).toBeNull();
    expect(container.querySelector('.v3-composer-notices .oc-visually-hidden[role="status"]').textContent)
      .toContain('2 个附件待发送');
  });

  it('removes a just-uploaded attachment when X is clicked', async () => {
    const attachmentDrafts = new Map();
    const composerDraftStore = {
      inputDrafts: new Map(),
      structuredMentionDrafts: new Map(),
      attachmentDrafts,
      persist: vi.fn(),
    };
    const file = new File(['just uploaded'], 'fresh.pdf', { type: 'application/pdf' });
    api.uploadFile.mockResolvedValueOnce({
      file_key: 'fresh.pdf',
      url: '/uploads/files/fresh.pdf',
      name: 'fresh.pdf',
      size: file.size,
      mime_type: 'application/pdf',
    });

    await mountComposer({ composerDraftStore });
    await act(async () => {
      Simulate.click(container.querySelector('button.v3-composer-plus'));
    });
    const fileInput = container.querySelector('input[type="file"]');
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] });
    await act(async () => {
      Simulate.change(fileInput);
      await flushPromises();
    });
    expect(attachmentDrafts.get('new-task')).toHaveLength(1);

    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="移除附件：fresh.pdf"]'));
      await flushPromises();
    });

    expect(attachmentDrafts.get('new-task') ?? []).toEqual([]);
    expect(container.querySelector('[aria-label="移除附件：fresh.pdf"]')).toBeNull();
  });

  it('keeps a phone-uploaded attachment removed across later polls in the same document', async () => {
    const composerDraftStore = createDraftWithPhoneUpload('live-upload');
    api.getMobileUploadSession.mockResolvedValue({
      session_id: 'live-upload',
      files: [{
        file_key: 'live-brief.pdf',
        url: '/uploads/files/live-brief.pdf',
        name: 'live-brief.pdf',
        size: 2048,
        type: 'file',
        mime_type: 'application/pdf',
      }],
    });

    await mountComposer({ composerDraftStore });
    await vi.waitFor(() => expect(composerDraftStore.getAttachmentDraft('new-task')).toHaveLength(1));

    // The file was added through the poll path in THIS document, so the
    // phone-upload file-key ref knows it; removal must still stick.
    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="移除附件：live-brief.pdf"]'));
      await flushPromises();
    });
    expect(composerDraftStore.getAttachmentDraft('new-task')).toEqual([]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
      await flushPromises();
    });
    expect(api.getMobileUploadSession).toHaveBeenCalledTimes(2);
    expect(composerDraftStore.getAttachmentDraft('new-task')).toEqual([]);
    expect(container.querySelector('[aria-label="移除附件：live-brief.pdf"]')).toBeNull();
  });

  it('keeps a restored attachment removable while another upload is in flight', async () => {
    const attachmentDrafts = new Map();
    const composerDraftStore = {
      inputDrafts: new Map(),
      structuredMentionDrafts: new Map(),
      attachmentDrafts,
      persist: vi.fn(),
    };
    attachmentDrafts.set('new-task', [{
      type: 'file',
      name: 'kept.pdf',
      content: {
        type: 'file',
        payload: { file_key: 'kept.pdf', url: '/uploads/files/kept.pdf', name: 'kept.pdf' },
      },
    }]);
    let resolveUpload;
    api.uploadFile.mockReturnValueOnce(new Promise((resolve) => {
      resolveUpload = resolve;
    }));

    await mountComposer({ composerDraftStore });
    await act(async () => {
      Simulate.click(container.querySelector('button.v3-composer-plus'));
    });
    const fileInput = container.querySelector('input[type="file"]');
    const file = new File(['second upload'], 'pending.pdf', { type: 'application/pdf' });
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] });
    await act(async () => {
      Simulate.change(fileInput);
      await Promise.resolve();
    });
    // The batch upload is still in flight; the already-uploaded attachment
    // must stay removable.
    expect(container.querySelector('.v3-attachment-notice').textContent).toContain('正在上传');
    expect(container.querySelector('[aria-label="移除附件：kept.pdf"]')).not.toBeNull();
    expect(container.querySelector('[aria-label="移除附件：kept.pdf"]').disabled).toBe(false);

    await act(async () => {
      Simulate.click(container.querySelector('[aria-label="移除附件：kept.pdf"]'));
      await flushPromises();
    });
    expect(attachmentDrafts.get('new-task') ?? []).toEqual([]);

    await act(async () => {
      resolveUpload({
        file_key: 'pending.pdf',
        url: '/uploads/files/pending.pdf',
        name: 'pending.pdf',
        size: file.size,
        mime_type: 'application/pdf',
      });
      await flushPromises();
    });
    // The in-flight upload must not resurrect the removed attachment.
    expect(attachmentDrafts.get('new-task') ?? []).toEqual([]);

    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await mountComposer({ composerDraftStore });
    expect(attachmentDrafts.get('new-task') ?? []).toEqual([]);
  });


  it('clears the new-task draft from both storage copies after a successful send', async () => {
    const composerDraftStore = createComposerDraftStore('sent-draft-context');
    composerDraftStore.setAttachmentDraft('new-task', [{
      type: 'file',
      name: 'brief.pdf',
      content: { type: 'file', payload: { file_key: 'brief.pdf' } },
    }]);
    composerDraftStore.persist();

    const onResolveAgentTopic = vi.fn().mockResolvedValue({ topicId: 'p2p_1_21' });
    await mountComposer({
      composerDraftStore,
      initialAgent: agents[0],
      onResolveAgentTopic,
    });
    await typeInto(container.querySelector('textarea.v3-composer-input'), '发送这条任务');
    await pressEnter(container.querySelector('textarea.v3-composer-input'));

    expect(onResolveAgentTopic).toHaveBeenCalledWith(
      agents[0],
      expect.objectContaining({ text: '发送这条任务' }),
    );
    expect(sessionStorage.getItem('catsco_composer_drafts:v1:sent-draft-context')).toBeNull();
    expect(localStorage.getItem('catsco_composer_drafts:v1:sent-draft-context')).toBeNull();

    const freshContext = createComposerDraftStore('sent-draft-context');
    expect(freshContext.getInputDraft('new-task')).toBe('');
    expect(freshContext.getAttachmentDraft('new-task')).toEqual([]);
  });

  it('clears a sent draft when the Agent roster refreshes during the send', async () => {
    const composerDraftStore = createComposerDraftStore('sent-draft-roster-refresh');
    let resolveSend;
    api.sendMessage.mockReturnValueOnce(new Promise((resolve) => {
      resolveSend = resolve;
    }));

    await mountComposer({
      composerDraftStore,
      initialAgent: agents[0],
      onSelectedAgentChange: (agent) => {
        if (!agent) return;
        writeComposerTaskContextDraft(composerDraftStore, 'new-task', { agent });
        composerDraftStore.persist();
      },
    });
    await typeInto(container.querySelector('textarea.v3-composer-input'), '发送后应清除');
    await pressEnter(container.querySelector('textarea.v3-composer-input'));
    await vi.waitFor(() => expect(api.sendMessage).toHaveBeenCalledTimes(1));

    api.getAgents.mockResolvedValueOnce({ agents: [{ ...agents[0] }] });
    await act(async () => {
      window.dispatchEvent(new Event('cc:data-changed'));
      await flushPromises();
    });
    await act(async () => {
      resolveSend({ seq_id: 113 });
      await flushPromises();
    });

    expect(composerDraftStore.getInputDraft('new-task')).toBe('');
    expect(composerDraftStore.getAttachmentDraft('new-task')).toEqual([]);
    expect(composerDraftStore.getTaskContextDraft('new-task')).toBeNull();
    expect(sessionStorage.getItem('catsco_composer_drafts:v1:sent-draft-roster-refresh')).toBeNull();
    expect(localStorage.getItem('catsco_composer_drafts:v1:sent-draft-roster-refresh')).toBeNull();

    await typeInto(container.querySelector('textarea.v3-composer-input'), '新的未发送草稿');
    expect(composerDraftStore.getTaskContextDraft('new-task')).toEqual(
      expect.objectContaining({ agent: expect.objectContaining({ uid: 21 }) }),
    );
  });

  it('keeps a draft re-typed identically while the send is in flight', async () => {
    const composerDraftStore = createComposerDraftStore('retype-in-flight');
    let resolveSend;
    api.sendMessage.mockReturnValueOnce(new Promise((resolve) => {
      resolveSend = resolve;
    }));

    await mountComposer({
      composerDraftStore,
      initialAgent: agents[0],
      onResolveAgentTopic: vi.fn().mockResolvedValue({ topicId: 'p2p_1_22' }),
    });
    const textarea = container.querySelector('textarea.v3-composer-input');
    await typeInto(textarea, '重打同样的话');
    await pressEnter(textarea);
    await vi.waitFor(() => expect(api.sendMessage).toHaveBeenCalledTimes(1));

    await act(async () => {
      await typeInto(textarea, '重打同样的话');
      await flushPromises();
    });
    await act(async () => {
      resolveSend({ seq_id: 114 });
      await flushPromises();
    });

    expect(composerDraftStore.getInputDraft('new-task')).toBe('重打同样的话');
    expect(localStorage.getItem('catsco_composer_drafts:v1:retype-in-flight')).not.toBeNull();
  });

  it('retains the new-task draft in both storage copies when creation fails', async () => {
    const composerDraftStore = createComposerDraftStore('creation-failure');
    const onResolveAgentTopic = vi.fn().mockRejectedValue(new Error('创建失败'));
    await mountComposer({
      composerDraftStore,
      initialAgent: agents[0],
      onResolveAgentTopic,
    });
    const textarea = container.querySelector('textarea.v3-composer-input');
    await typeInto(textarea, '失败后保留草稿');
    await pressEnter(textarea);
    await act(async () => {
      await flushPromises();
    });

    expect(onResolveAgentTopic).toHaveBeenCalledTimes(1);
    expect(api.sendMessage).not.toHaveBeenCalled();
    expect(composerDraftStore.getInputDraft('new-task')).toBe('失败后保留草稿');
    expect(sessionStorage.getItem('catsco_composer_drafts:v1:creation-failure')).not.toBeNull();
    expect(localStorage.getItem('catsco_composer_drafts:v1:creation-failure')).not.toBeNull();
  });

  it('persists an attachment when navigation unmounts the composer during upload', async () => {
    const attachmentDrafts = new Map();
    const composerDraftStore = {
      inputDrafts: new Map(),
      structuredMentionDrafts: new Map(),
      attachmentDrafts,
      persist: vi.fn(),
    };
    let resolveUpload;
    api.uploadFile.mockReturnValueOnce(new Promise((resolve) => {
      resolveUpload = resolve;
    }));

    const file = new File(['draft attachment'], 'brief.pdf', { type: 'application/pdf' });
    await mountComposer({ composerDraftStore });
    await act(async () => {
      Simulate.click(container.querySelector('button.v3-composer-plus'));
    });
    const fileInput = container.querySelector('input[type="file"]');
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] });
    await act(async () => {
      Simulate.change(fileInput);
      await Promise.resolve();
    });
    expect(api.uploadFile).toHaveBeenCalledTimes(1);

    await act(async () => {
      root.unmount();
    });
    await act(async () => {
      resolveUpload({
        file_key: 'brief.pdf',
        url: '/uploads/files/brief.pdf',
        name: 'brief.pdf',
        size: file.size,
        mime_type: 'application/pdf',
      });
      await flushPromises();
    });

    expect(attachmentDrafts.get('new-task')).toEqual([
      expect.objectContaining({
        type: 'file',
        name: 'brief.pdf',
        content: expect.objectContaining({
          payload: expect.objectContaining({ file_key: 'brief.pdf' }),
        }),
      }),
    ]);
    expect(composerDraftStore.persist).toHaveBeenCalled();
  });

  it('does not overwrite a newer text draft when an old upload finishes late', async () => {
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

    const file = new File(['draft attachment'], 'brief.pdf', { type: 'application/pdf' });
    await mountComposer({ composerDraftStore });
    await act(async () => {
      Simulate.click(container.querySelector('button.v3-composer-plus'));
    });
    const fileInput = container.querySelector('input[type="file"]');
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] });
    await act(async () => {
      Simulate.change(fileInput);
      await Promise.resolve();
    });

    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await mountComposer({ composerDraftStore });
    await typeInto(
      container.querySelector('textarea.v3-composer-input'),
      '新的草稿内容',
    );

    await act(async () => {
      resolveUpload({
        file_key: 'brief.pdf',
        url: '/uploads/files/brief.pdf',
        name: 'brief.pdf',
        size: file.size,
        mime_type: 'application/pdf',
      });
      await flushPromises();
    });

    expect(inputDrafts.get('new-task')).toBe('新的草稿内容');
    expect(attachmentDrafts.get('new-task')).toEqual([
      expect.objectContaining({ name: 'brief.pdf' }),
    ]);
  });

  it('drops an old upload when a newer composer sends and clears the draft', async () => {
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

    const file = new File(['draft attachment'], 'brief.pdf', { type: 'application/pdf' });
    await mountComposer({ composerDraftStore });
    await act(async () => {
      Simulate.click(container.querySelector('button.v3-composer-plus'));
    });
    const fileInput = container.querySelector('input[type="file"]');
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] });
    await act(async () => {
      Simulate.change(fileInput);
      await Promise.resolve();
    });

    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await mountComposer({ composerDraftStore });
    await typeInto(
      container.querySelector('textarea.v3-composer-input'),
      '先发送这条新草稿',
    );
    await pressEnter(container.querySelector('textarea.v3-composer-input'));

    expect(inputDrafts.get('new-task')).toBeUndefined();
    expect(attachmentDrafts.get('new-task')).toBeUndefined();

    await act(async () => {
      resolveUpload({
        file_key: 'brief.pdf',
        url: '/uploads/files/brief.pdf',
        name: 'brief.pdf',
        size: file.size,
        mime_type: 'application/pdf',
      });
      await flushPromises();
    });

    expect(inputDrafts.get('new-task')).toBeUndefined();
    expect(attachmentDrafts.get('new-task')).toBeUndefined();
  });

  it('clears a sent draft when the send resolves after navigation unmounts the composer', async () => {
    const attachmentDrafts = new Map([[
      'new-task',
      [{ type: 'file', name: 'brief.pdf' }],
    ]]);
    const inputDrafts = new Map();
    const composerDraftStore = {
      inputDrafts,
      structuredMentionDrafts: new Map(),
      attachmentDrafts,
      persist: vi.fn(),
    };
    let resolveSend;
    api.sendMessage.mockReturnValueOnce(new Promise((resolve) => {
      resolveSend = resolve;
    }));

    await mountComposer({ composerDraftStore });
    await typeInto(
      container.querySelector('textarea.v3-composer-input'),
      '发送后不应再次恢复',
    );
    await act(async () => {
      Simulate.keyDown(container.querySelector('textarea.v3-composer-input'), {
        key: 'Enter',
        shiftKey: false,
      });
      await Promise.resolve();
    });
    await vi.waitFor(() => expect(api.sendMessage).toHaveBeenCalledTimes(1));

    await act(async () => {
      root.unmount();
    });
    await act(async () => {
      resolveSend({ seq_id: 111 });
      await flushPromises();
    });

    expect(inputDrafts.get('new-task')).toBeUndefined();
    expect(attachmentDrafts.get('new-task')).toBeUndefined();
    expect(composerDraftStore.persist).toHaveBeenCalled();
  });

  it('keeps a newer draft written while the previous send is in flight', async () => {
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

    await mountComposer({ composerDraftStore });
    await typeInto(
      container.querySelector('textarea.v3-composer-input'),
      '第一条任务',
    );
    await pressEnter(container.querySelector('textarea.v3-composer-input'));
    await vi.waitFor(() => expect(api.sendMessage).toHaveBeenCalledTimes(1));

    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await mountComposer({ composerDraftStore });
    await typeInto(
      container.querySelector('textarea.v3-composer-input'),
      '发送期间新写的任务',
    );

    await act(async () => {
      resolveSend({ seq_id: 112 });
      await flushPromises();
    });

    expect(inputDrafts.get('new-task')).toBe('发送期间新写的任务');
  });

  it('persists phone-uploaded attachments when navigation unmounts the composer during polling', async () => {
    const composerDraftStore = createDraftWithPhoneUpload('draft-upload');
    let resolvePoll;
    api.getMobileUploadSession.mockReturnValueOnce(new Promise((resolve) => {
      resolvePoll = resolve;
    }));

    await mountComposer({ composerDraftStore });
    await vi.waitFor(() => expect(api.getMobileUploadSession).toHaveBeenCalledWith('draft-upload'));

    await act(async () => {
      root.unmount();
    });
    await act(async () => {
      resolvePoll({
        session_id: 'draft-upload',
        files: [{
          file_key: 'phone-brief.pdf',
          url: '/uploads/files/phone-brief.pdf',
          name: 'phone-brief.pdf',
          size: 2048,
          type: 'file',
          mime_type: 'application/pdf',
        }],
      });
      await flushPromises();
    });

    sessionStorage.clear();
    const restored = createComposerDraftStore('7');
    expect(restored.getAttachmentDraft('new-task')).toEqual([
      expect.objectContaining({
        type: 'file',
        name: 'phone-brief.pdf',
        content: expect.objectContaining({
          payload: expect.objectContaining({ file_key: 'phone-brief.pdf' }),
        }),
      }),
    ]);
  });

  it('resumes a persisted phone upload session after the new-task composer remounts', async () => {
    const composerDraftStore = createComposerDraftStore('7');
    const session = { session_id: 'new-task-resume', upload_url: '/mobile-upload/new-task-resume' };
    api.createMobileUploadSession.mockResolvedValueOnce(session);
    api.getMobileUploadSession.mockResolvedValue({
      session_id: 'new-task-resume',
      files: [],
    });

    await mountComposer({ composerDraftStore });
    const dialog = await openPhoneUpload();
    expect(api.createMobileUploadSession).toHaveBeenCalledWith('');
    expect(dialog.querySelector('[aria-label="QR code"] svg')).not.toBeNull();
    expect(dialog.textContent).toContain(window.location.origin + session.upload_url);
    expect(composerDraftStore.getPhoneUploadSession('new-task')).toMatchObject(session);
    expect(api.getMobileUploadSession).toHaveBeenCalledWith('new-task-resume');

    await act(async () => root.unmount());
    root = createRoot(container);
    api.getMobileUploadSession.mockResolvedValueOnce({
      session_id: 'new-task-resume',
      files: [{
        file_key: 'new-task-resume.pdf',
        url: '/uploads/files/new-task-resume.pdf',
        name: 'new-task-resume.pdf',
        size: 19,
        type: 'file',
        mime_type: 'application/pdf',
      }],
    });
    const restored = createComposerDraftStore('7');
    await mountComposer({ composerDraftStore: restored });
    await vi.waitFor(() => expect(restored.getAttachmentDraft('new-task')).toHaveLength(1));

    expect(api.getMobileUploadSession).toHaveBeenNthCalledWith(2, 'new-task-resume');
    expect(document.querySelector('[role="dialog"][aria-label="手机扫码上传"]')).toBeNull();
    expect(restored.getAttachmentDraft('new-task')[0].content.payload.file_key)
      .toBe('new-task-resume.pdf');
    const reopened = await openPhoneUpload();
    expect(reopened.textContent).toContain(window.location.origin + session.upload_url);
    expect(api.createMobileUploadSession).toHaveBeenCalledTimes(1);
  });

  it('keeps the draft when phone upload creation fails and allows retrying from the menu', async () => {
    const composerDraftStore = createComposerDraftStore('7');
    api.createMobileUploadSession
      .mockRejectedValueOnce(new Error('手机上传暂不可用'))
      .mockResolvedValueOnce({ session_id: 'retry', upload_url: '/mobile-upload/retry' });
    api.getMobileUploadSession.mockResolvedValue({ session_id: 'retry', files: [] });
    await mountComposer({ composerDraftStore });
    await typeInto(container.querySelector('textarea'), '保留这份草稿');

    const dialog = await openPhoneUpload();
    expect(dialog.textContent).toContain('手机上传暂不可用');
    expect(composerDraftStore.getPhoneUploadSession('new-task')).toBeNull();
    expect(api.getMobileUploadSession).not.toHaveBeenCalled();
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(dialog.isConnected).toBe(false);

    const retried = await openPhoneUpload();
    expect(retried.textContent).not.toContain('手机上传暂不可用');
    expect(retried.querySelector('[aria-label="QR code"] svg')).not.toBeNull();
    expect(api.getMobileUploadSession).toHaveBeenCalledWith('retry');
    expect(composerDraftStore.getInputDraft('new-task')).toBe('保留这份草稿');
  });

  it('shows voice input on the new task composer and inserts the final transcript', async () => {
    let callbacks;
    const session = {
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      cancel: vi.fn(),
    };
    const createVoiceSession = vi.fn((options) => {
      callbacks = options;
      return session;
    });
    await mountComposer({ voiceInputAvailable: true, createVoiceSession });

    const textarea = container.querySelector('textarea.v3-composer-input');
    await typeInto(textarea, '整理：');
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    await act(async () => {
      Simulate.click(container.querySelector('button[aria-label="开始语音输入"]'));
      await flushPromises();
    });
    await act(async () => {
      callbacks.onFinal('今天的会议记录');
      vi.runOnlyPendingTimers();
    });

    expect(createVoiceSession).toHaveBeenCalledTimes(1);
    expect(session.start).toHaveBeenCalledTimes(1);
    expect(textarea.value).toBe('整理：今天的会议记录');
  });

  it('supports the same touch-hold voice overlay on the new task composer', async () => {
    const session = {
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      cancel: vi.fn(),
    };
    await mountComposer({
      voiceInputAvailable: true,
      createVoiceSession: () => session,
    });

    const voiceButton = container.querySelector('button[aria-label="开始语音输入"]');
    await act(async () => {
      voiceButton.dispatchEvent(new PointerEvent('pointerdown', {
        bubbles: true,
        pointerId: 17,
        pointerType: 'touch',
        clientY: 720,
      }));
      vi.advanceTimersByTime(300);
      await flushPromises();
    });

    expect(container.querySelector('.v3-voice-hold-overlay')).not.toBeNull();
    expect(container.querySelector('.v3-voice-hold-wave svg')).not.toBeNull();
    expect(session.start).toHaveBeenCalledTimes(1);

    await act(async () => {
      voiceButton.dispatchEvent(new PointerEvent('pointerup', {
        bubbles: true,
        pointerId: 17,
        pointerType: 'touch',
        clientY: 720,
      }));
      await flushPromises();
    });

    expect(session.stop).toHaveBeenCalledTimes(1);
  });

  it('shows the selected Agent inline without opening a popup', async () => {
    const { onResolveAgentTopic } = await mountComposer({ initialAgent: agents[1] });

    expect(container.querySelector('.v3-agent-picker-button')).toBeNull();
    expect(container.querySelector('.v3-agent-picker-menu')).toBeNull();
    expect(container.querySelector('[role="radiogroup"][aria-label="任务助手"]')).not.toBeNull();
    expect(container.querySelector('.cc-new-task-agent-option-check')).toBeNull();
    expect(container.querySelector('.cc-new-task-agent-selector-label')).toBeNull();
    expect(container.querySelector('[role="radio"][aria-checked="true"]').getAttribute('aria-label'))
      .toBe('运营数据助手');
    expect(onResolveAgentTopic).not.toHaveBeenCalled();
    expect(api.sendMessage).not.toHaveBeenCalled();
  });

  it('keeps the instruction while switching the inline Agent and sends it to that Agent', async () => {
    const onResolveAgentTopic = vi.fn().mockResolvedValue({ topicId: 'grp_402' });
    const onSelectedAgentChange = vi.fn();
    await mountComposer({ onResolveAgentTopic, onSelectedAgentChange });
    const textarea = container.querySelector('textarea.v3-composer-input');
    await typeInto(textarea, '整理本周运营数据');
    await act(async () => {
      Simulate.click(container.querySelector('[role="radio"][aria-label="运营数据助手"]'));
    });
    expect(textarea.value).toBe('整理本周运营数据');
    expect(onSelectedAgentChange).toHaveBeenLastCalledWith(expect.objectContaining({ uid: 22 }));
    expect(onResolveAgentTopic).not.toHaveBeenCalled();
    expect(api.sendMessage).not.toHaveBeenCalled();
    await pressEnter(textarea);
    expect(onResolveAgentTopic).toHaveBeenCalledWith(
      expect.objectContaining({ uid: 22 }),
      { text: '整理本周运营数据', attachments: [] },
    );
    expect(api.sendMessage).toHaveBeenCalledWith('grp_402', { type: 'text', content: '整理本周运营数据', client_msg_id: expect.any(String), metadata: { client_msg_id: expect.any(String) } });
  });

  it('selects an adjacent Agent first and opens settings only on the centered Agent', async () => {
    await mountComposer();
    const dispatch = vi.spyOn(window, 'dispatchEvent');
    try {
      const adjacent = container.querySelector('[role="radio"][aria-checked="false"]');
      await act(async () => Simulate.click(adjacent));
      const opens = () => dispatch.mock.calls.filter(([event]) => event.type === 'cc:open-agent-manager');
      expect(opens()).toHaveLength(0);
      expect(adjacent.getAttribute('aria-checked')).toBe('true');
      await act(async () => Simulate.click(adjacent));
      expect(opens()).toHaveLength(1);
      expect(api.sendMessage).not.toHaveBeenCalled();
    } finally {
      dispatch.mockRestore();
    }
  });

  it('opens a shared Agent profile directly and returns to the same selection', async () => {
    api.getAgents.mockResolvedValueOnce({ agents: [{ ...agents[0], relation: 'friend', is_cloud: true }] });
    await mountComposer();
    const selected = container.querySelector('[role="radio"][aria-checked="true"]');
    await act(async () => Simulate.click(selected));
    const dialog = document.body.querySelector('.cc-agent-profile-shell');
    expect(dialog?.textContent).toContain('代码审查助手');
    expect(dialog?.querySelectorAll('[role="tab"]')).toHaveLength(3);
    await act(async () => Simulate.click(dialog.querySelector('[aria-label="返回"]')));
    expect(document.body.querySelector('.cc-agent-profile-shell')).toBeNull();
    expect(selected.getAttribute('aria-checked')).toBe('true');
    expect(api.sendMessage).not.toHaveBeenCalled();
  });

  it('switches the vertical Agent wheel with arrow keys', async () => {
    const onSelectedAgentChange = vi.fn();
    await mountComposer({ onSelectedAgentChange });
    await act(async () => {
      Simulate.keyDown(container.querySelector('[role="radiogroup"]'), { key: 'ArrowDown' });
    });
    expect(onSelectedAgentChange).toHaveBeenLastCalledWith(expect.objectContaining({ uid: 22 }));
    expect(document.activeElement.getAttribute('aria-label')).toBe('运营数据助手');
    await act(async () => {
      Simulate.keyDown(container.querySelector('[role="radiogroup"]'), { key: 'Home' });
    });
    expect(onSelectedAgentChange).toHaveBeenLastCalledWith(expect.objectContaining({ uid: 21 }));
  });

  it('confirms the centered Agent after native scrolling stops', async () => {
    const onSelectedAgentChange = vi.fn();
    const { onResolveAgentTopic } = await mountComposer({ onSelectedAgentChange });
    const wheel = container.querySelector('[role="radiogroup"]');
    await act(async () => {
      wheel.scrollTop = 28;
      Simulate.scroll(wheel);
    });
    expect(onSelectedAgentChange).toHaveBeenLastCalledWith(expect.objectContaining({ uid: 21 }));
    await act(async () => { vi.advanceTimersByTime(150); });
    expect(onSelectedAgentChange).toHaveBeenLastCalledWith(expect.objectContaining({ uid: 22 }));
    expect(wheel.querySelector('[aria-checked="true"]').getAttribute('aria-label')).toBe('运营数据助手');
    expect(wheel.scrollTop).toBe(28);
    expect(onResolveAgentTopic).not.toHaveBeenCalled();
    expect(api.sendMessage).not.toHaveBeenCalled();
  });

  it('reports the selected Agent before a new task is sent', async () => {
    const onSelectedAgentChange = vi.fn();
    await mountComposer({ onSelectedAgentChange });

    expect(onSelectedAgentChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ uid: 21, display_name: '代码审查助手' }),
    );
  });

  it('defaults to an owned cloud Agent, with newest additions first within each priority', async () => {
    const roster = [
      { uid: 31, display_name: '本地自建', relation: 'owner', is_cloud: false, added_at: '2026-11-13T10:00:00Z' },
      { uid: 32, display_name: '新添加云端', relation: 'friend', is_cloud: true, added_at: '2026-11-13T10:00:00Z' },
      { uid: 33, display_name: '较早自建云端', relation: 'owner', is_cloud: true, added_at: '2026-11-11T10:00:00Z' },
      { uid: 34, display_name: '最新自建云端', relation: 'owner', is_cloud: true, added_at: '2026-11-12T10:00:00Z' },
    ];
    api.getAgents.mockResolvedValue({ agents: roster });
    await mountComposer();
    expect(container.querySelector('[aria-checked="true"]').getAttribute('aria-label')).toBe('最新自建云端');
    expect([...container.querySelectorAll('[role="radio"]')].map(node => node.getAttribute('aria-label')))
      .toEqual(['最新自建云端', '较早自建云端', '新添加云端', '本地自建']);
    expect(api.getMyBots).not.toHaveBeenCalled();
  });

  it('defaults to the most recently added cloud Agent when none are owned', async () => {
    api.getAgents.mockResolvedValue({ agents: [
      { ...agents[0], relation: 'friend', is_cloud: true, added_at: '2026-11-01T00:00:00Z' },
      { ...agents[1], relation: 'friend', is_cloud: true, added_at: '2026-11-12T00:00:00Z' },
    ] });
    await mountComposer();
    expect(container.querySelector('[aria-checked="true"]').getAttribute('aria-label')).toBe('运营数据助手');
  });

  it('recognizes the ownership flag when choosing an owned cloud default', async () => {
    api.getAgents.mockResolvedValue({ agents: [
      { ...agents[0], relation: 'friend', is_cloud: true },
      { ...agents[1], is_owner: true, is_cloud: true },
    ] });
    await mountComposer();
    expect(container.querySelector('[aria-checked="true"]').getAttribute('aria-label')).toBe('运营数据助手');
  });

  it('defaults to the previous successful task cloud Agent ahead of owned cloud Agents', async () => {
    api.getAgents.mockResolvedValue({ agents: [
      { ...agents[0], relation: 'owner', is_cloud: true },
      { ...agents[1], relation: 'friend', is_cloud: true },
    ] });
    rememberLastTaskAgent('7', agents[1]);
    await mountComposer();
    expect(container.querySelector('[aria-checked="true"]').getAttribute('aria-label')).toBe('运营数据助手');
  });

  it('uses the latest created account task when browser memory is absent or stale', async () => {
    api.getAgents.mockResolvedValue({ agents: [
      { ...agents[0], relation: 'owner', is_cloud: true },
      { ...agents[1], relation: 'friend', is_cloud: true },
    ] });
    rememberLastTaskAgent('7', agents[0]);
    api.getGroups.mockResolvedValue({ groups: [
      { id: 101, owner_id: 7, kind: 'agent_task', agent_ids: [21], created_at: '2026-11-01T10:00:00Z', last_time: '2026-11-16T10:00:00Z' },
      { id: 102, owner_id: 7, kind: 'agent_task', agent_ids: [22], created_at: '2026-11-15T10:00:00Z' },
      { id: 103, owner_id: 8, kind: 'agent_task', agent_ids: [21], created_at: '2026-11-16T10:00:00Z' },
      { id: 104, owner_id: 7, kind: 'standard', agent_ids: [21], created_at: '2026-11-16T11:00:00Z' },
    ] });
    await mountComposer();
    expect(container.querySelector('[aria-checked="true"]').getAttribute('aria-label')).toBe('运营数据助手');
  });

  it('reuses a shared self-hosted assistant from the latest account task', async () => {
    api.getAgents.mockResolvedValue({ agents: [
      { uid: 1532, display_name: '云准助手', relation: 'friend', is_cloud: true },
      { uid: 586, display_name: '理中客', relation: 'friend', is_cloud: false },
    ] });
    rememberLastTaskAgent('7', { uid: 1532 });
    api.getGroups.mockResolvedValue({ groups: [
      { id: 7318, owner_id: 7, kind: 'agent_task', agent_ids: [1532], created_at: '2026-11-16T05:01:38Z' },
      { id: 7326, owner_id: 7, kind: 'agent_task', agent_ids: [586], created_at: '2026-11-16T05:59:40Z' },
    ] });
    await mountComposer();
    expect(container.querySelector('[aria-checked="true"]').getAttribute('aria-label')).toBe('理中客');
  });

  it('falls back to owned cloud when the latest created account task used a local Agent', async () => {
    api.getAgents.mockResolvedValue({ agents: [
      { ...agents[0], relation: 'owner', is_cloud: true },
      { ...agents[1], relation: 'owner', is_cloud: false },
    ] });
    rememberLastTaskAgent('7', agents[1]);
    api.getGroups.mockResolvedValue({ groups: [
      { id: 101, owner_id: 7, kind: 'agent_task', agent_ids: [22], created_at: '2026-11-15T10:00:00Z' },
    ] });
    await mountComposer();
    expect(container.querySelector('[aria-checked="true"]').getAttribute('aria-label')).toBe('代码审查助手');
  });

  it('uses browser memory when account task history cannot be loaded', async () => {
    api.getAgents.mockResolvedValue({ agents: [
      { ...agents[0], relation: 'owner', is_cloud: true },
      { ...agents[1], relation: 'friend', is_cloud: true },
    ] });
    rememberLastTaskAgent('7', agents[1]);
    api.getGroups.mockRejectedValueOnce(new Error('history unavailable'));
    await mountComposer();
    expect(container.querySelector('[aria-checked="true"]').getAttribute('aria-label')).toBe('运营数据助手');
  });

  it('limits the optional history read and uses the saved Agent when it times out', async () => {
    api.getAgents.mockResolvedValue({ agents: [
      { ...agents[0], relation: 'owner', is_cloud: true },
      { ...agents[1], relation: 'friend', is_cloud: true },
    ] });
    rememberLastTaskAgent('7', agents[1]);
    api.getGroups.mockReturnValueOnce(new Promise(() => {}));
    await mountComposer();
    expect(api.getGroups).toHaveBeenCalledWith(expect.objectContaining({ timeoutMs: 700 }));
    await act(async () => { await vi.advanceTimersByTimeAsync(700); });
    expect(container.querySelector('[aria-checked="true"]').getAttribute('aria-label')).toBe('运营数据助手');
  });

  it.each(['missing', 'local', 'other-account'])('falls back to owned cloud Agents for an unusable last-task preference (%s)', async (reason) => {
    api.getAgents.mockResolvedValue({ agents: [
      { ...agents[0], relation: 'owner', is_cloud: true },
      { ...agents[1], relation: reason === 'local' ? 'owner' : 'friend', is_cloud: reason !== 'local' },
    ] });
    rememberLastTaskAgent(reason === 'other-account' ? '8' : '7', reason === 'missing' ? { uid: 999 } : agents[1]);
    await mountComposer();
    expect(container.querySelector('[aria-checked="true"]').getAttribute('aria-label')).toBe('代码审查助手');
  });

  it('remembers the Agent after a successful task send and restores it on the next new task', async () => {
    api.getAgents.mockResolvedValue({ agents: [
      { ...agents[0], relation: 'owner', is_cloud: true },
      { ...agents[1], relation: 'friend', is_cloud: true },
    ] });
    await mountComposer();
    await act(async () => {
      Simulate.click(container.querySelector('[role="radio"][aria-label="运营数据助手"]'));
    });
    expect(readLastTaskAgent('7')).toBe('');
    await typeInto(container.querySelector('textarea'), '创建一项新任务');
    await pressEnter(container.querySelector('textarea'));
    expect(readLastTaskAgent('7')).toBe('22');
    await act(async () => root.render(null));
    await mountComposer();
    expect(container.querySelector('[aria-checked="true"]').getAttribute('aria-label')).toBe('运营数据助手');
  });

  it('keeps the previous successful task preference when sending the next task fails', async () => {
    rememberLastTaskAgent('7', agents[0]);
    api.sendMessage.mockRejectedValueOnce(new Error('发送失败'));
    await mountComposer();
    await act(async () => {
      Simulate.click(container.querySelector('[role="radio"][aria-label="运营数据助手"]'));
    });
    await typeInto(container.querySelector('textarea'), '发送失败的任务');
    await pressEnter(container.querySelector('textarea'));
    expect(readLastTaskAgent('7')).toBe('21');
  });

  it('keeps an explicit Agent choice even when a higher-priority default is available', async () => {
    api.getAgents.mockResolvedValue({ agents: [
      { ...agents[0], relation: 'owner', is_cloud: true, added_at: '2026-11-13T00:00:00Z' },
      { ...agents[1], relation: 'friend', is_cloud: false, added_at: '2026-11-01T00:00:00Z' },
    ] });
    rememberLastTaskAgent('7', agents[0]);
    await mountComposer({ initialAgent: agents[1] });
    expect(container.querySelector('[aria-checked="true"]').getAttribute('aria-label')).toBe('运营数据助手');
    await act(async () => {
      window.dispatchEvent(new Event('cc:data-changed'));
      await flushPromises();
    });
    expect(container.querySelector('[aria-checked="true"]').getAttribute('aria-label')).toBe('运营数据助手');
  });

  it('uses owned bot cloud metadata on older servers without blocking selection on lookup failure', async () => {
    api.getMyBots.mockResolvedValueOnce({ bots: [{ ...agents[1], tenant_name: 'my-cloud' }] });
    await mountComposer();
    expect(container.querySelector('[aria-checked="true"]').getAttribute('aria-label')).toBe('运营数据助手');
    api.getMyBots.mockRejectedValueOnce(new Error('metadata unavailable'));
    await act(async () => {
      window.dispatchEvent(new Event('cc:data-changed'));
      await flushPromises();
    });
    expect(container.querySelectorAll('[role="radio"]')).toHaveLength(2);
    expect(container.querySelector('[aria-checked="true"]').getAttribute('aria-label')).toBe('运营数据助手');
  });

  it('accumulates continuous wheel input and smoothly settles on the centered Agent', async () => {
    const roster = [...agents, { uid: 23, display_name: '研究助手' }, { uid: 24, display_name: '写作助手' }];
    api.getAgents.mockResolvedValue({ agents: roster });
    const onSelectedAgentChange = vi.fn();
    await mountComposer({ onSelectedAgentChange });
    onSelectedAgentChange.mockClear();
    const wheel = container.querySelector('[role="radiogroup"]');
    await act(async () => {
      for (let i = 0; i < 3; i++) {
        wheel.dispatchEvent(new WheelEvent('wheel', { deltaY: 80, bubbles: true, cancelable: true }));
        vi.advanceTimersByTime(16);
      }
    });
    expect(wheel.scrollTop).toBeGreaterThan(0);
    expect(wheel.scrollTop).toBeLessThan(84);
    expect(onSelectedAgentChange).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(500); });
    expect(wheel.scrollTop).toBe(84);
    expect(wheel.querySelector('[aria-checked="true"]').getAttribute('aria-label')).toBe('写作助手');
    expect(onSelectedAgentChange).toHaveBeenCalledTimes(1);
    expect(onSelectedAgentChange).toHaveBeenLastCalledWith(expect.objectContaining({ uid: 24 }));
  });

  it('accumulates every step in a fast wheel gesture', async () => {
    api.getAgents.mockResolvedValue({ agents: [...agents,
      ...Array.from({ length: 6 }, (_, index) => ({ uid: index + 23, display_name: `助手${index + 3}` })),
    ] });
    await mountComposer();
    const wheel = container.querySelector('[role="radiogroup"]');
    await act(async () => {
      for (let step = 0; step < 5; step++) {
        wheel.dispatchEvent(new WheelEvent('wheel', { deltaY: 1200, bubbles: true, cancelable: true }));
        vi.advanceTimersByTime(8);
      }
      vi.advanceTimersByTime(500);
    });
    expect(wheel.scrollTop).toBe(140);
    expect(wheel.querySelector('[aria-checked="true"]').getAttribute('aria-label')).toBe('助手6');
  });

  it.each([1, 10, 100, 1200])('moves to the adjacent Agent for one wheel input (pixel delta %s)', async (deltaY) => {
    await mountComposer();
    const wheel = container.querySelector('[role="radiogroup"]');
    await act(async () => {
      const event = new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true });
      Object.defineProperty(event, 'wheelDeltaY', { value: -180 });
      wheel.dispatchEvent(event);
      vi.advanceTimersByTime(32);
    });
    expect(wheel.scrollTop).toBeGreaterThan(14);
    await act(async () => { vi.advanceTimersByTime(500); });
    expect(wheel.scrollTop).toBe(28);
    expect(wheel.querySelector('[aria-checked="true"]').getAttribute('aria-label')).toBe('运营数据助手');
  });

  it('accumulates small touchpad events by distance instead of moving one Agent per event', async () => {
    api.getAgents.mockResolvedValue({ agents: [...agents,
      { uid: 23, display_name: '研究助手' }, { uid: 24, display_name: '写作助手' },
    ] });
    await mountComposer();
    const wheel = container.querySelector('[role="radiogroup"]');
    await act(async () => {
      for (let index = 0; index < 33; index++) {
        const event = new WheelEvent('wheel', { deltaY: 2, bubbles: true, cancelable: true });
        Object.defineProperty(event, 'wheelDeltaY', { value: -6 });
        wheel.dispatchEvent(event);
        vi.advanceTimersByTime(8);
      }
    });
    expect(wheel.scrollTop).toBe(0);
    await act(async () => {
      wheel.dispatchEvent(new WheelEvent('wheel', { deltaY: 2, bubbles: true, cancelable: true }));
      vi.advanceTimersByTime(500);
    });
    expect(wheel.scrollTop).toBe(28);
    expect(wheel.querySelector('[aria-checked="true"]').getAttribute('aria-label')).toBe('运营数据助手');
  });

  it('keeps large touchpad events in the same precise gesture and allows longer swipes', async () => {
    api.getAgents.mockResolvedValue({ agents: [...agents,
      { uid: 23, display_name: '研究助手' }, { uid: 24, display_name: '写作助手' },
      { uid: 25, display_name: '设计助手' },
    ] });
    await mountComposer();
    const wheel = container.querySelector('[role="radiogroup"]');
    await act(async () => {
      for (const deltaY of [2, 38, 80, 80, 40]) {
        const event = new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true });
        Object.defineProperty(event, 'wheelDeltaY', { value: -deltaY * 3 });
        wheel.dispatchEvent(event);
        vi.advanceTimersByTime(8);
      }
      vi.advanceTimersByTime(500);
    });
    expect(wheel.scrollTop).toBe(84);
  });

  it('preserves touchpad distance while crossing multiple centered Agents', async () => {
    api.getAgents.mockResolvedValue({ agents: [...agents,
      { uid: 23, display_name: '研究助手' }, { uid: 24, display_name: '写作助手' },
    ] });
    await mountComposer();
    const wheel = container.querySelector('[role="radiogroup"]');
    await act(async () => {
      for (let index = 0; index < 120; index++) {
        wheel.dispatchEvent(new WheelEvent('wheel', { deltaY: 2, bubbles: true, cancelable: true }));
        vi.advanceTimersByTime(8);
      }
      vi.advanceTimersByTime(500);
    });
    expect(wheel.scrollTop).toBe(84);
  });

  it('drops unused touchpad distance between gestures and when reversing direction', async () => {
    await mountComposer({ initialAgent: agents[1] });
    const wheel = container.querySelector('[role="radiogroup"]');
    await act(async () => {
      for (const deltaY of [30, -30, -30]) {
        wheel.dispatchEvent(new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true }));
        vi.advanceTimersByTime(8);
      }
      vi.advanceTimersByTime(200);
      wheel.dispatchEvent(new WheelEvent('wheel', { deltaY: -30, bubbles: true, cancelable: true }));
      vi.advanceTimersByTime(500);
    });
    expect(wheel.scrollTop).toBe(28);
  });

  it('keeps touchpad deltas out of mouse tick calibration when switching devices', async () => {
    api.getAgents.mockResolvedValue({ agents: [...agents, { uid: 23, display_name: '研究助手' }] });
    await mountComposer();
    const wheel = container.querySelector('[role="radiogroup"]');
    await act(async () => {
      const touchpadEvent = new WheelEvent('wheel', { deltaY: 1, bubbles: true, cancelable: true });
      Object.defineProperty(touchpadEvent, 'wheelDeltaY', { value: -3 });
      wheel.dispatchEvent(touchpadEvent);
      vi.advanceTimersByTime(200);
      const mouseEvent = new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true });
      Object.defineProperty(mouseEvent, 'wheelDeltaY', { value: -180 });
      wheel.dispatchEvent(mouseEvent);
      vi.advanceTimersByTime(500);
    });
    expect(wheel.scrollTop).toBe(28);
  });

  it('handles a native mouse notch during a precise gesture without jumping to the end', async () => {
    api.getAgents.mockResolvedValue({ agents: [...agents,
      ...Array.from({ length: 18 }, (_, index) => ({ uid: index + 23, display_name: `助手${index + 3}` })),
    ] });
    await mountComposer();
    const wheel = container.querySelector('[role="radiogroup"]');
    await act(async () => {
      const preciseEvent = new WheelEvent('wheel', { deltaY: 2, bubbles: true, cancelable: true });
      Object.defineProperty(preciseEvent, 'wheelDeltaY', { value: -6 });
      wheel.dispatchEvent(preciseEvent);
      vi.advanceTimersByTime(16);
      const mouseEvent = new WheelEvent('wheel', { deltaY: 1200, bubbles: true, cancelable: true });
      Object.defineProperty(mouseEvent, 'wheelDeltaY', { value: -180 });
      wheel.dispatchEvent(mouseEvent);
      vi.advanceTimersByTime(500);
    });
    expect(wheel.scrollTop).toBe(28);
  });

  it.each([[120, 180], [180, 120]])('recognizes individual native ticks after their scale changes (%s to %s)', async (first, next) => {
    api.getAgents.mockResolvedValue({ agents: [...agents,
      ...Array.from({ length: 8 }, (_, index) => ({ uid: index + 23, display_name: `助手${index + 3}` })),
    ] });
    await mountComposer();
    const wheel = container.querySelector('[role="radiogroup"]');
    for (const nativeDelta of [first, next, next * 3]) {
      await act(async () => {
        const event = new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true });
        Object.defineProperty(event, 'wheelDeltaY', { value: -nativeDelta });
        wheel.dispatchEvent(event);
        vi.advanceTimersByTime(200);
      });
    }
    expect(wheel.scrollTop).toBe(140);
  });

  it('leaves touchpad pinch zoom to the browser', async () => {
    await mountComposer();
    const wheel = container.querySelector('[role="radiogroup"]');
    const event = new WheelEvent('wheel', { deltaY: 80, ctrlKey: true, bubbles: true, cancelable: true });
    await act(async () => {
      wheel.dispatchEvent(event);
      vi.advanceTimersByTime(500);
    });
    expect(event.defaultPrevented).toBe(false);
    expect(wheel.scrollTop).toBe(0);
  });

  it('preserves multiple native wheel ticks combined into one event', async () => {
    api.getAgents.mockResolvedValue({ agents: [...agents,
      { uid: 23, display_name: '研究助手' }, { uid: 24, display_name: '写作助手' }, { uid: 25, display_name: '设计助手' },
    ] });
    await mountComposer();
    const wheel = container.querySelector('[role="radiogroup"]');
    for (const wheelDeltaY of [-180, -540]) {
      await act(async () => {
        const event = new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true });
        Object.defineProperty(event, 'wheelDeltaY', { value: wheelDeltaY });
        wheel.dispatchEvent(event);
        vi.advanceTimersByTime(500);
      });
    }
    expect(wheel.scrollTop).toBe(112);
    expect(wheel.querySelector('[aria-checked="true"]').getAttribute('aria-label')).toBe('设计助手');
  });

  it('responds to reversing direction before the wheel finishes settling', async () => {
    await mountComposer();
    const wheel = container.querySelector('[role="radiogroup"]');
    await act(async () => {
      wheel.dispatchEvent(new WheelEvent('wheel', { deltaY: 80, bubbles: true, cancelable: true }));
      vi.advanceTimersByTime(32);
      wheel.dispatchEvent(new WheelEvent('wheel', { deltaY: -80, bubbles: true, cancelable: true }));
      vi.advanceTimersByTime(500);
    });
    expect(wheel.scrollTop).toBe(0);
    expect(wheel.querySelector('[aria-checked="true"]').getAttribute('aria-label')).toBe('代码审查助手');
  });

  it('cancels wheel momentum when an Agent is chosen explicitly', async () => {
    await mountComposer();
    const wheel = container.querySelector('[role="radiogroup"]');
    await act(async () => {
      wheel.dispatchEvent(new WheelEvent('wheel', { deltaY: 80, bubbles: true, cancelable: true }));
      vi.advanceTimersByTime(16);
      Simulate.click(wheel.querySelector('[aria-label="代码审查助手"]'));
      vi.advanceTimersByTime(500);
    });
    expect(wheel.scrollTop).toBe(0);
    expect(wheel.querySelector('[aria-checked="true"]').getAttribute('aria-label')).toBe('代码审查助手');
  });

  it.each([1, -1])('keeps the list moving in the input direction while settling (%s)', async (direction) => {
    const roster = [...agents, { uid: 23, display_name: '研究助手' },
      { uid: 24, display_name: '写作助手' }, { uid: 25, display_name: '设计助手' }];
    api.getAgents.mockResolvedValue({ agents: roster });
    await mountComposer({ initialAgent: direction > 0 ? roster[0] : roster[4] });
    const wheel = container.querySelector('[role="radiogroup"]');
    const positions = [wheel.scrollTop];
    await act(async () => {
      wheel.dispatchEvent(new WheelEvent('wheel', { deltaY: direction * 100, bubbles: true, cancelable: true }));
    });
    for (let frame = 0; frame < 40; frame++) {
      await act(async () => { vi.advanceTimersByTime(16); });
      positions.push(wheel.scrollTop);
    }
    for (let index = 1; index < positions.length; index++) {
      expect(direction * (positions[index] - positions[index - 1])).toBeGreaterThanOrEqual(0);
    }
    const movements = positions.slice(1).map((position, index) => direction * (position - positions[index]));
    for (let index = 1; index < movements.length; index++) {
      expect(movements[index]).toBeLessThanOrEqual(movements[index - 1] + 0.001);
    }
    expect(wheel.scrollTop).toBe(direction > 0 ? 28 : 84);
    expect(wheel.querySelector('[aria-checked="true"]').getAttribute('aria-label'))
      .toBe(direction > 0 ? '运营数据助手' : '写作助手');
  });

  it('finishes settling when the browser rounds scroll positions to physical pixels', async () => {
    api.getAgents.mockResolvedValue({ agents: [...agents,
      { uid: 23, display_name: '研究助手' }, { uid: 24, display_name: '写作助手' },
    ] });
    await mountComposer();
    const wheel = container.querySelector('[role="radiogroup"]');
    let scrollTop = 0;
    Object.defineProperty(wheel, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value) => { scrollTop = Math.floor(value * 1.5) / 1.5; },
    });
    await act(async () => {
      wheel.dispatchEvent(new WheelEvent('wheel', { deltaY: 1200, bubbles: true, cancelable: true }));
      vi.advanceTimersByTime(600);
    });
    expect(wheel.scrollTop).toBe(28);
    expect(wheel.style.scrollSnapType).toBe('');
    expect(wheel.querySelector('[aria-checked="true"]').getAttribute('aria-label')).toBe('运营数据助手');
  });

  it('tilts the neighboring names toward the center and keeps the centered name facing forward', async () => {
    await mountComposer({ initialAgent: agents[1] });
    const options = container.querySelectorAll('.cc-new-task-agent-option');
    expect(options[0].style.transform).toContain('rotateX(24deg)');
    expect(options[1].style.transform).toContain('rotateX(0deg)');
    expect(options[1].style.transform).toContain('scale(1)');
    await act(async () => {
      Simulate.keyDown(container.querySelector('[role="radiogroup"]'), { key: 'Home' });
    });
    expect(options[0].style.transform).toContain('rotateX(0deg)');
    expect(options[1].style.transform).toContain('rotateX(-24deg)');
  });

  it('compensates fractional scroll rounding in the visual transform', async () => {
    await mountComposer();
    const wheel = container.querySelector('[role="radiogroup"]');
    let scrollTop = 0;
    let requestedScrollTop = 0;
    Object.defineProperty(wheel, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value) => {
        requestedScrollTop = value;
        scrollTop = Math.floor(value * 1.5) / 1.5;
      },
    });
    await act(async () => {
      wheel.dispatchEvent(new WheelEvent('wheel', { deltaY: 80, bubbles: true, cancelable: true }));
      vi.advanceTimersByTime(16);
    });
    expect(scrollTop).not.toBe(requestedScrollTop);
    const offset = Number(wheel.children[0].style.transform.match(/^translateY\(([^p]+)px\)/)[1]);
    expect(offset).toBeCloseTo(scrollTop - requestedScrollTop, 8);
    await act(async () => { vi.advanceTimersByTime(500); });
    expect(wheel.children[1].style.transform).toContain('translateY(0px)');
  });

  it('interpolates the visual emphasis before confirming a new Agent', async () => {
    const onSelectedAgentChange = vi.fn();
    await mountComposer({ onSelectedAgentChange });
    onSelectedAgentChange.mockClear();
    const wheel = container.querySelector('[role="radiogroup"]');
    await act(async () => {
      wheel.dispatchEvent(new WheelEvent('wheel', { deltaY: 80, bubbles: true, cancelable: true }));
      vi.advanceTimersByTime(16);
    });
    const next = wheel.querySelector('[aria-label="运营数据助手"]');
    expect(Number(next.style.opacity)).toBeGreaterThan(0.5);
    expect(Number(next.style.opacity)).toBeLessThan(1);
    expect(onSelectedAgentChange).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(500); });
    expect(Number(next.style.opacity)).toBe(1);
    expect(onSelectedAgentChange).toHaveBeenCalledTimes(1);
  });

  it('sends to the visibly centered Agent if Enter is pressed during scrolling', async () => {
    const { onResolveAgentTopic } = await mountComposer();
    await typeInto(container.querySelector('textarea'), '检查当前选中的助手');
    const wheel = container.querySelector('[role="radiogroup"]');
    await act(async () => {
      wheel.dispatchEvent(new WheelEvent('wheel', { deltaY: 80, bubbles: true, cancelable: true }));
      vi.advanceTimersByTime(32);
    });
    expect(wheel.scrollTop).toBeGreaterThan(14);
    expect(wheel.querySelector('[aria-checked="true"]').getAttribute('aria-label')).toBe('代码审查助手');
    await pressEnter(container.querySelector('textarea'));
    expect(onResolveAgentTopic).toHaveBeenCalledWith(expect.objectContaining({ uid: 22 }), {
      text: '检查当前选中的助手', attachments: [],
    });
  });

  it('creates the selected Agent task from the first instruction, sends, then activates it on Enter', async () => {
    const order = [];
    const resolvedTopic = {
      topicId: 'grp_401',
      groupId: 401,
      isGroup: true,
      name: '检查这段代码',
    };
    const onResolveAgentTopic = vi.fn().mockImplementation(async (agent, draft) => {
      order.push('resolve');
      expect(agent.uid).toBe(21);
      expect(draft).toEqual({ text: '检查这段代码', attachments: [] });
      return resolvedTopic;
    });
    api.sendMessage.mockImplementationOnce(async (topicId, payload) => {
      order.push('send');
      expect(topicId).toBe('grp_401');
      expect(payload.content).toBe('检查这段代码');
      return { seq_id: 102 };
    });
    const onActivateTopic = vi.fn().mockImplementation(async (topic) => {
      order.push('activate');
      expect(topic).toBe(resolvedTopic);
    });
    await mountComposer({ onResolveAgentTopic, onActivateTopic });

    const textarea = container.querySelector('textarea.v3-composer-input');
    await typeInto(textarea, '检查这段代码');
    await pressEnter(textarea);

    expect(order).toEqual(['resolve', 'send', 'activate']);
    expect(onResolveAgentTopic).toHaveBeenCalledTimes(1);
    expect(api.sendMessage).toHaveBeenCalledWith('grp_401', { type: 'text', content: '检查这段代码', client_msg_id: expect.any(String), metadata: { client_msg_id: expect.any(String) } });
    expect(onActivateTopic).toHaveBeenCalledWith(resolvedTopic, expect.objectContaining({ messageId: 102 }));
  });

  it('shows the first bubble before creation and carries the acknowledged message into the task', async () => {
    let finishCreate;
    const onResolveAgentTopic = vi.fn(() => new Promise(resolve => { finishCreate = resolve; }));
    const { onActivateTopic } = await mountComposer({ heading: <h1>新任务</h1>, onResolveAgentTopic });
    const textarea = container.querySelector('textarea.v3-composer-input');
    await typeInto(textarea, '查询进度');
    await pressEnter(textarea);
    expect(container.querySelector('.cc-first-turn .v3-message.is-self').textContent).toContain('查询进度');
    expect(container.querySelector('.cc-first-turn').getAttribute('aria-busy')).toBe('true');
    expect(container.querySelector('.cc-first-turn').textContent).not.toContain('发送中');
    expect(container.textContent).not.toContain('正在创建任务并发送');
    expect(container.textContent).not.toContain('正在思考');
    expect(textarea.value).toBe('');
    expect(textarea.disabled).toBe(true);
    expect(api.sendMessage).not.toHaveBeenCalled();
    await act(async () => finishCreate({ topicId: 'grp_401' }));
    expect(onActivateTopic).toHaveBeenCalledWith({ topicId: 'grp_401' }, expect.objectContaining({
      message: expect.objectContaining({ topic_id: 'grp_401', seq_id: 101, content: '查询进度', from_uid: '7' }),
      agent: expect.objectContaining({ display_name: '代码审查助手' }),
    }));
  });

  it.each(['重新发送', '编辑消息'])('keeps the failed first message for %s', async action => {
    const { onResolveAgentTopic, onActivateTopic } = await mountComposer({ heading: <h1>新任务</h1> });
    const textarea = container.querySelector('textarea.v3-composer-input');
    api.sendMessage.mockRejectedValueOnce(new Error('连接中断'));
    await typeInto(textarea, '检查这段代码');
    await pressEnter(textarea);
    expect(container.querySelector('.cc-first-turn').textContent).toContain('检查这段代码');
    expect(container.querySelector('.cc-first-turn').getAttribute('aria-busy')).toBe('false');
    expect(onActivateTopic).not.toHaveBeenCalled();
    const trigger = container.querySelector('.cc-first-send-warning');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('.cc-first-send-menu')).toBeNull();
    await act(async () => Simulate.click(trigger));
    const menu = document.getElementById(trigger.getAttribute('aria-controls'));
    expect(menu.textContent).toContain('未确认送达');
    const button = [...menu.querySelectorAll('[role="menuitem"]')].find(b => b.textContent === action);
    await act(async () => Simulate.click(button));
    expect(document.querySelector('.cc-first-send-menu')).toBeNull();
    if (action === '编辑消息') {
      expect(textarea.value).toBe('检查这段代码');
      expect(textarea.disabled).toBe(false);
      expect(container.querySelector('.cc-first-turn')).toBeNull();
      expect(api.sendMessage).toHaveBeenCalledTimes(1);
    } else {
      expect(onResolveAgentTopic).toHaveBeenCalledTimes(1);
      expect(api.sendMessage).toHaveBeenCalledTimes(2);
      expect(api.sendMessage.mock.calls[1][1].client_msg_id).toBe(api.sendMessage.mock.calls[0][1].client_msg_id);
      expect(onActivateTopic).toHaveBeenCalledTimes(1);
    }
  });

  it('dismisses the first message menu without sending and reconciles a lost acknowledgement on retry', async () => {
    const { onActivateTopic, onResolveAgentTopic } = await mountComposer({ heading: <h1>新任务</h1> });
    const textarea = container.querySelector('textarea.v3-composer-input');
    api.sendMessage.mockRejectedValueOnce(new Error('连接中断'));
    await typeInto(textarea, '检查这段代码');
    await pressEnter(textarea);
    const trigger = container.querySelector('.cc-first-send-warning');
    await act(async () => trigger.click());
    expect(document.activeElement.textContent).toBe('重新发送');
    await act(async () => Simulate.keyDown(document.activeElement, { key: 'ArrowRight' }));
    expect(document.activeElement.textContent).toBe('编辑消息');
    await act(async () => Simulate.keyDown(document.activeElement, { key: 'ArrowLeft' }));
    expect(document.activeElement.textContent).toBe('重新发送');
    await act(async () => Simulate.keyDown(document.activeElement, { key: 'Escape' }));
    expect(document.activeElement).toBe(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    await act(async () => trigger.click());
    await act(async () => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
    expect(document.querySelector('.cc-first-send-menu')).toBeNull();
    expect(onActivateTopic).not.toHaveBeenCalled();
    const { client_msg_id } = api.sendMessage.mock.calls[0][1];
    api.getMessages.mockResolvedValueOnce({ messages: [{ seq_id: 567, client_msg_id, from_uid: '7' }] });
    await act(async () => trigger.click());
    await act(async () => {
      const retry = document.activeElement;
      retry.click();
      retry.click();
      await flushPromises();
    });
    expect(api.getMessages).toHaveBeenCalledTimes(1);
    expect(onResolveAgentTopic).toHaveBeenCalledTimes(1);
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
    expect(onActivateTopic).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ messageId: 567 }));
  });

  it('restores text and the uploaded file when editing a failed first message', async () => {
    await mountComposer({ heading: <h1>新任务</h1>, composerDraftStore: createComposerDraftStore('7') });
    const file = new File(['data'], 'brief.pdf', { type: 'application/pdf' });
    api.uploadFile.mockResolvedValueOnce({
      file_key: file.name, url: '/uploads/files/brief.pdf', name: file.name, size: file.size, mime_type: file.type,
    });
    await act(async () => Simulate.click(container.querySelector('button.v3-composer-plus')));
    const fileInput = container.querySelector('input[type="file"]');
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] });
    await act(async () => {
      Simulate.change(fileInput);
      await flushPromises();
    });
    const textarea = container.querySelector('textarea.v3-composer-input');
    api.sendMessage.mockRejectedValueOnce(new Error('连接中断'));
    await typeInto(textarea, '看下这个文件');
    await pressEnter(textarea);
    await act(async () => container.querySelector('.cc-first-send-warning').click());
    await act(async () => document.querySelectorAll('.cc-first-send-menu [role="menuitem"]')[1].click());
    expect(textarea.value).toBe('看下这个文件');
    expect(container.querySelector('.v3-composer-attachment-chip.is-file').textContent).toContain('brief.pdf');
    expect(api.uploadFile).toHaveBeenCalledTimes(1);
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('does not submit Enter while a Chinese IME composition is active', async () => {
    const { onResolveAgentTopic, onActivateTopic } = await mountComposer();
    const textarea = container.querySelector('textarea.v3-composer-input');
    await typeInto(textarea, '正在输入中文');

    const composingEnter = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(composingEnter, 'isComposing', { value: true });
    await act(async () => {
      textarea.dispatchEvent(composingEnter);
      await flushPromises();
    });

    expect(onResolveAgentTopic).not.toHaveBeenCalled();
    expect(api.sendMessage).not.toHaveBeenCalled();
    expect(onActivateTopic).not.toHaveBeenCalled();
    expect(textarea.value).toBe('正在输入中文');
  });

  it('does a final phone upload sync before creating the task and sends the uploaded file', async () => {
    const uploadedImage = {
      file_key: 'phone-cat.jpg',
      url: '/uploads/images/phone-cat.jpg',
      name: 'phone-cat.jpg',
      size: 2048,
      type: 'image',
      mime_type: 'image/jpeg',
    };
    const composerDraftStore = createComposerDraftStore('7');
    api.createMobileUploadSession.mockResolvedValueOnce({
      session_id: 'draft-upload',
      upload_url: '/mobile-upload/draft-upload',
    });
    api.getMobileUploadSession
      .mockResolvedValueOnce({ session_id: 'draft-upload', files: [] })
      .mockResolvedValue({ session_id: 'draft-upload', files: [uploadedImage] });
    const resolvedTopic = { topicId: 'p2p_1_21', name: '代码审查助手' };
    const onResolveAgentTopic = vi.fn().mockImplementation(async (_agent, draft) => {
      expect(draft.text).toBe('分析手机上传的图片');
      expect(draft.attachments).toEqual([
        expect.objectContaining({
          type: 'image',
          name: 'phone-cat.jpg',
          content: expect.objectContaining({
            payload: expect.objectContaining({ file_key: 'phone-cat.jpg' }),
          }),
        }),
      ]);
      return resolvedTopic;
    });
    const onActivateTopic = vi.fn();
    await mountComposer({ composerDraftStore, onResolveAgentTopic, onActivateTopic });

    const dialog = await openPhoneUpload();
    await act(async () => { dialog.querySelector('button[aria-label="关闭手机上传"]').click(); });
    expect(dialog.isConnected).toBe(false);
    expect(api.getMobileUploadSession).toHaveBeenCalledWith('draft-upload');

    const textarea = container.querySelector('textarea.v3-composer-input');
    await typeInto(textarea, '分析手机上传的图片');
    await pressEnter(textarea);

    expect(api.getMobileUploadSession).toHaveBeenCalledTimes(2);
    expect(composerDraftStore.getPhoneUploadSession('new-task')).toBeNull();
    expect(onResolveAgentTopic).toHaveBeenCalledTimes(1);
    expect(api.sendMessage).toHaveBeenCalledWith(
      'p2p_1_21',
      expect.objectContaining({
        type: 'text',
        content: '分析手机上传的图片',
        content_blocks: expect.arrayContaining([
          { type: 'text', text: '分析手机上传的图片' },
          expect.objectContaining({
            type: 'image',
            payload: expect.objectContaining({
              file_key: 'phone-cat.jpg',
              url: '/uploads/images/phone-cat.jpg',
              name: 'phone-cat.jpg',
            }),
          }),
        ]),
      }),
    );
    expect(onActivateTopic).toHaveBeenCalledWith(resolvedTopic, { agentUid: 21, messageId: 101 });
  });

  it('keeps a potentially delivered first message and retries with one task and one message key', async () => {
    api.sendMessage.mockRejectedValueOnce(new Error('network unavailable'));
    const onResolveAgentTopic = vi.fn().mockResolvedValue({ topicId: 'grp_402', groupId: 402, isGroup: true });
    const onActivateTopic = vi.fn();
    await mountComposer({ onResolveAgentTopic, onActivateTopic });

    const textarea = container.querySelector('textarea.v3-composer-input');
    await typeInto(textarea, '不要丢失这段输入');
    await pressEnter(textarea);

    expect(api.sendMessage).toHaveBeenCalledWith('grp_402', { type: 'text', content: '不要丢失这段输入', client_msg_id: expect.any(String), metadata: { client_msg_id: expect.any(String) } });
    expect(api.disbandGroup).not.toHaveBeenCalled();
    expect(onActivateTopic).not.toHaveBeenCalled();
    expect(textarea.value).toBe('不要丢失这段输入');
    expect(container.textContent).toContain('任务已保留');
    await pressEnter(textarea);
    expect(onResolveAgentTopic).toHaveBeenCalledTimes(1);
    expect(api.sendMessage.mock.calls[1]).toEqual(api.sendMessage.mock.calls[0]);
    expect(onActivateTopic).toHaveBeenCalledTimes(1);
  });

  it('opens the original task without another POST when history confirms delivery', async () => {
    api.sendMessage.mockRejectedValueOnce(new Error('original send failure'));
    const onResolveAgentTopic = vi.fn().mockResolvedValue({ topicId: 'grp_403', groupId: 403, isGroup: true });
    const onActivateTopic = vi.fn();
    await mountComposer({ onResolveAgentTopic, onActivateTopic });

    const textarea = container.querySelector('textarea.v3-composer-input');
    await typeInto(textarea, '保留原始错误');
    await pressEnter(textarea);

    expect(api.disbandGroup).not.toHaveBeenCalled();
    expect(textarea.value).toBe('保留原始错误');
    const client_msg_id = api.sendMessage.mock.calls[0][1].client_msg_id;
    api.getMessages.mockResolvedValueOnce({ messages: [{ metadata: { client_msg_id }, id: 913 }] });
    await pressEnter(textarea);
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
    expect(onActivateTopic).toHaveBeenCalledWith(expect.objectContaining({ topicId: 'grp_403' }), expect.objectContaining({ messageId: 913 }));
  });

  it('keeps the first instruction when task creation fails', async () => {
    const onResolveAgentTopic = vi.fn().mockRejectedValueOnce(new Error('task creation unavailable'));
    const onActivateTopic = vi.fn();
    await mountComposer({ initialAgent: agents[1], onResolveAgentTopic, onActivateTopic });

    const textarea = container.querySelector('textarea.v3-composer-input');
    await typeInto(textarea, '稍后还要继续发送');
    await pressEnter(textarea);

    expect(onResolveAgentTopic).toHaveBeenCalledWith(
      agents[1],
      { text: '稍后还要继续发送', attachments: [] },
    );
    expect(api.sendMessage).not.toHaveBeenCalled();
    expect(onActivateTopic).not.toHaveBeenCalled();
    expect(textarea.value).toBe('稍后还要继续发送');
    expect(container.textContent).toContain('task creation unavailable');
  });
});

async function typeInto(textarea, value) {
  await act(async () => {
    textarea.value = value;
    Simulate.change(textarea, { target: { value } });
    await flushPromises();
  });
}

async function pressEnter(textarea) {
  await act(async () => {
    Simulate.keyDown(textarea, { key: 'Enter', shiftKey: false });
    await flushPromises();
  });
}

async function flushPromises(count = 8) {
  for (let index = 0; index < count; index += 1) {
    await Promise.resolve();
  }
}
