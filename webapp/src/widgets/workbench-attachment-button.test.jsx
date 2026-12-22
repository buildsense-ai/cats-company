import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../api';
import { setToken } from '../auth-session';
import { createComposerDraftStore, invalidateComposerDraftRevision } from '../utils/composer-draft-storage';
import EmptyTaskComposer from './empty-task-composer';
import MessagesView from '../views/messages-view';

vi.mock('../api', async importOriginal => {
  const actual = await importOriginal();
  return {
    ...actual,
    api: {
      ...actual.api,
      getAgents: async () => ({ agents: [{ uid: 2, display_name: '助手', is_bot: true, is_cloud: true }] }),
      getGroups: async () => ({ groups: [] }),
      getConversationFork: async () => { throw Object.assign(Error(), { status: 404 }); },
      getMessages: async () => ({ messages: [] }),
      getFriends: async () => ({ friends: [] }),
      getAgentQuota: async () => ({ configured: false, shared: true }),
      getCloudWorkers: async () => ({ workers: [] }),
      getTutorialTasks: async () => ({ tasks: [] }),
      listArtifactApps: async () => ({ apps: [] }),
      getCloudArtifacts: async () => ({ artifacts: [] }),
      getAgentFiles: async () => ({ files: [] }),
      getConversations: vi.fn(), getWorkbenchFiles: vi.fn(), getTopicFiles: vi.fn(), sendMessage: vi.fn(), uploadFile: vi.fn(),
    },
    resolveMediaURL: url => url?.startsWith('/uploads/') ? 'https://cdn.example' + url : url,
    onWSMessage: () => () => {},
  };
});

const files = [
  { id: '1:0', type: 'file', name: '周报.pdf', file_key: 'a.pdf', url: '/uploads/files/a.pdf?token=hidden' },
  { id: '2:0', type: 'image', name: '封面.png', url: '/uploads/images/b.png', thumbnail: 'https://unsafe.example' },
  { id: '3:0', type: 'file', name: '看板.html', file_key: 'files/c.html', url: '/uploads/files/c.html' },
  { id: '4:0', type: 'file', name: '外链.doc', url: 'https://unsafe.example/uploads/files/d.doc' },
  { id: '5:0', type: 'file', name: '冲突.pdf', file_key: 'other.pdf', url: '/uploads/files/e.pdf' },
  { id: '6:0', type: 'file', name: '超限.zip', size: 3 * 1024 ** 3, url: '/uploads/files/f.zip' },
];

let root, container, store;
const token = userId => 'test.' + btoa(JSON.stringify({ userId })) + '.test';
const dialog = () => document.querySelector('.cc-workbench-picker');
const click = async element => act(async () => element.click());
const checkbox = name => [...dialog().querySelectorAll('label')].find(label => label.textContent.includes(name))?.querySelector('input');
const add = () => click(dialog().querySelector('.cc-workbench-add'));
const open = async () => {
  await click(container.querySelector('.v3-composer-plus'));
  await click([...container.querySelectorAll('.v3-attachment-menu button')].find(button => button.textContent === '从工作台选择'));
};

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
  localStorage.clear();
  sessionStorage.clear();
  setToken(token(1));
  store = createComposerDraftStore(1);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  api.getConversations.mockReset().mockResolvedValue({ conversations: [{ topic_id: 'grp_11', name: '资料整理' }] });
  // Existing cases also exercise servers without the aggregated route.
  api.getWorkbenchFiles.mockReset().mockRejectedValue(Object.assign(Error(), { status: 404 }));
  api.getTopicFiles.mockReset().mockResolvedValue({ files });
  api.sendMessage.mockReset().mockResolvedValue({ seq_id: 12 });
});
afterEach(async () => {
  await act(async () => root.unmount());
  setToken(null);
  container.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const mount = (key = 'new-task') => act(async () => {
  root.render(key === 'new-task'
    ? <EmptyTaskComposer userId={1} composerDraftStore={store} onResolveAgentTopic={async () => ({ topicId: 'grp_12' })}
        onActivateTopic={vi.fn()} />
    : <MessagesView user={{ uid: 1 }} topic={key} topicName="当前会话" isGroup={false} composerDraftStore={store} />);
});

it.each(['new-task', 'p2p_1_2'])('opens the existing local picker for non-transferable files in %s', async key => {
  api.getTopicFiles.mockResolvedValue({ files: [files[3]] });
  store.setInputDraft(key, '别丢这段话');
  await mount(key);
  await open();
  expect(dialog().querySelector('.cc-workbench-add').textContent).toBe('从本地上传');
  const picker = vi.spyOn(container.querySelector('.v3-attachment-menu input[type="file"]'), 'click');
  await add();
  expect(picker).toHaveBeenCalledTimes(1);
  expect(dialog()).toBeNull();
  expect(container.querySelector('textarea.v3-composer-input').value).toBe('别丢这段话');
  expect(api.sendMessage).not.toHaveBeenCalled();
});

it.each(['new-task', 'p2p_1_2'])('adds verified files to %s without sending or replacing the existing draft', async key => {
  const payload = { name: '原图.png', file_key: 'old.png', url: '/uploads/images/old.png' };
  store.setInputDraft(key, '请校对');
  store.setAttachmentDraft(key, [{ name: payload.name, type: 'image', content: { type: 'image', payload } }]);
  await mount(key);
  await open();
  expect(dialog().textContent).toContain('资料整理');
  expect(checkbox('外链.doc').disabled).toBe(true);
  expect(checkbox('冲突.pdf').disabled).toBe(true);
  expect(checkbox('超限.zip').disabled).toBe(true);
  await click(checkbox('封面.png'));
  await click(checkbox('周报.pdf'));
  await act(async () => Simulate.change(dialog().querySelector('input[type="search"]'), { target: { value: 'HTML' } }));
  expect(checkbox('周报.pdf')).toBeUndefined();
  await click(checkbox('看板.html'));
  expect(dialog().querySelector('.cc-workbench-chosen').textContent).toBe('封面.png周报.pdf看板.html');
  await add();
  expect(dialog()).toBeNull();
  expect(store.getInputDraft(key)).toBe('请校对');
  const added = store.getAttachmentDraft(key);
  expect(added.map(a => a.name)).toEqual(['原图.png', '封面.png', '周报.pdf', '看板.html']);
  expect(added[1].content.payload.thumbnail).toBe('/uploads/images/b.png');
  expect(added[2].content.payload.url).toBe('/uploads/files/a.pdf');
  expect(JSON.stringify(added)).not.toMatch(/hidden|unsafe|cdn\.example/);
  expect(api.uploadFile).not.toHaveBeenCalled();
  expect(api.sendMessage).not.toHaveBeenCalled();
  await open();
  expect(checkbox('周报.pdf').disabled).toBe(true);
  await click(dialog().querySelector('footer button'));
  await click(container.querySelector('button[aria-label="移除附件：周报.pdf"]'));
  expect(store.getAttachmentDraft(key).map(a => a.name)).toEqual(['原图.png', '封面.png', '看板.html']);
  if (key === 'new-task') {
    await click(container.querySelector('.v3-send'));
    expect(api.sendMessage).toHaveBeenCalledOnce();
    const message = api.sendMessage.mock.calls[0][1];
    expect(message.content_blocks.map(block => block.type)).toEqual(['text', 'image', 'image', 'file']);
    expect(message.content_blocks.at(-1).payload.name).toBe('看板.html');
  }
});

it('keeps keyboard focus inside the picker and cancels without adding selected files', async () => {
  await mount();
  await open();
  expect(document.activeElement.type).toBe('search');
  await click(checkbox('周报.pdf'));
  const press = key => act(async () => {
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, shiftKey: true }));
  });
  await press('Tab');
  expect(document.activeElement.textContent).toBe('添加（1）');
  await press('Escape');
  expect(dialog()).toBeNull();
  expect(store.getAttachmentDraft('new-task')).toEqual([]);
  expect(document.activeElement).toBe(container.querySelector('textarea'));
});

it('handles loading, retry and empty states without displaying raw server errors', async () => {
  let reject;
  api.getConversations.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }))
    .mockResolvedValueOnce({ conversations: [] });
  await mount();
  await open();
  expect(dialog().textContent).toContain('正在读取');
  await act(async () => reject(Error('private')));
  expect(dialog().textContent).not.toContain('private');
  await click(dialog().querySelector('[role="alert"] button'));
  expect(dialog().textContent).toContain('还没有文件');
});

it('loads older pages and rechecks that page before appending', async () => {
  api.getTopicFiles.mockResolvedValueOnce({ files: files.slice(0, 1), has_more: true, next_before_id: 33 });
  await mount();
  await open();
  await click(dialog().querySelector('.cc-workbench-options > button'));
  await click(checkbox('看板.html'));
  await add();
  expect(api.getTopicFiles).toHaveBeenLastCalledWith('grp_11', expect.objectContaining({ beforeId: 33 }));
  expect(store.getAttachmentDraft('new-task')[0].name).toBe('看板.html');
});

it('rejects revoked access and a replaced draft while leaving the draft intact', async () => {
  await mount();
  await open();
  await click(checkbox('周报.pdf'));
  api.getTopicFiles.mockRejectedValueOnce(Object.assign(Error(), { status: 403 }));
  await add();
  expect(dialog().textContent).toContain('无法确认');
  invalidateComposerDraftRevision(store, 'new-task');
  await add();
  expect(dialog().textContent).toContain('草稿已变化');
  expect(store.getAttachmentDraft('new-task')).toEqual([]);
});

it.each(['account', 'topic', 'cancel'])('discards late results after changing %s', async change => {
  await mount('p2p_1_2');
  await open();
  await click(checkbox('周报.pdf'));
  let finish;
  api.getTopicFiles.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await add();
  const signal = api.getTopicFiles.mock.calls.at(-1)[1].signal;
  if (change === 'account') await act(async () => setToken(token(9)));
  if (change === 'topic') await mount('p2p_1_3');
  if (change === 'cancel') await click(dialog().querySelector('footer button'));
  expect(signal.aborted).toBe(true);
  await act(async () => finish({ files }));
  expect(dialog()).toBeNull();
  expect(store.getAttachmentDraft('p2p_1_2')).toEqual([]);
  expect(store.getAttachmentDraft('p2p_1_3')).toEqual([]);
});

it('finds an old upload by cursor, ignores unrelated topics and verifies the source when adding', async () => {
  const beforeCreatedAt = '2026-01-01T00:00:00Z';
  api.getWorkbenchFiles.mockResolvedValueOnce({
    files: [{ ...files[1], topic_id: 'grp_hidden' }], has_more: true,
    next_before_id: 88, next_before_created_at: beforeCreatedAt,
  }).mockResolvedValueOnce({ files: [{ ...files[0], topic_id: 'grp_11' }] });
  await mount();
  await open();
  expect(checkbox('封面.png')).toBeUndefined();
  expect(api.getTopicFiles).not.toHaveBeenCalled();
  await click(dialog().querySelector('.cc-workbench-options > button'));
  expect(api.getWorkbenchFiles).toHaveBeenLastCalledWith(expect.objectContaining({ beforeId: 88, beforeCreatedAt }));
  await click(checkbox('周报.pdf'));
  await add();
  expect(api.getTopicFiles).toHaveBeenCalledExactlyOnceWith('grp_11', expect.objectContaining({ beforeId: 88, beforeCreatedAt }));
  expect(store.getAttachmentDraft('new-task')[0].name).toBe('周报.pdf');
});

it.each([403, 503])('does not fan out or report a false empty result after HTTP %i', async status => {
  api.getWorkbenchFiles.mockRejectedValueOnce(Object.assign(Error(), { status }))
    .mockResolvedValueOnce({ files: [{ ...files[0], topic_id: 'grp_11' }] });
  await mount();
  await open();
  expect(dialog().textContent).not.toContain('还没有文件');
  expect(api.getTopicFiles).not.toHaveBeenCalled();
  await click(dialog().querySelector('[role="alert"] button'));
  await click(checkbox('周报.pdf'));
  api.getTopicFiles.mockRejectedValueOnce(Object.assign(Error(), { status: 403 }));
  await add();
  expect(dialog().textContent).toContain('无法确认');
  expect(store.getAttachmentDraft('new-task')).toEqual([]);
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await open();
  expect(api.getWorkbenchFiles).toHaveBeenCalledTimes(3);
});

it('retries the interrupted page without losing the query and stops on a repeated cursor', async () => {
  const page = { has_more: true, next_before_id: 88, next_before_created_at: '2026-01-01T00:00:00Z' };
  api.getWorkbenchFiles.mockResolvedValueOnce({ ...page, files: [{ ...files[0], topic_id: 'grp_11' }] })
    .mockRejectedValueOnce(Object.assign(Error(), { status: 503 }))
    .mockResolvedValueOnce({ ...page, files: [] })
    .mockResolvedValueOnce({ files: [{ ...files[1], topic_id: 'grp_11' }] });
  await mount();
  await open();
  await click(dialog().querySelector('.cc-workbench-options > button'));
  const query = dialog().querySelector('input[type="search"]');
  await act(async () => Simulate.change(query, { target: { value: '封面' } }));
  expect(dialog().textContent).not.toContain('没有匹配');
  await click(dialog().querySelector('[role="alert"] button'));
  expect(dialog().textContent).toContain('重试');
  await click(dialog().querySelector('[role="alert"] button'));
  expect(checkbox('封面.png')).toBeTruthy();
  expect(query.value).toBe('封面');
  expect(checkbox('周报.pdf')).toBeUndefined();
  expect(api.getWorkbenchFiles.mock.calls.slice(1).map(([params]) => params.beforeId)).toEqual([88, 88, 88]);
  expect(api.getTopicFiles).not.toHaveBeenCalled();
});
