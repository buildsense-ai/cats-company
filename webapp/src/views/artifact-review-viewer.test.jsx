import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import ArtifactReviewViewer from './artifact-review-viewer';
import ArtifactAnnotationPermissions from '../widgets/artifact-annotation-permissions';
import { api } from '../api';
import { useAppReviewUnload } from '../utils/use-app-review-unload';

vi.mock('../api', () => ({
  api: {
    getArtifactReviewAccess: vi.fn(), getArtifactAnnotationConversation: vi.fn(),
    getArtifactAnnotationMembers: vi.fn(), changeArtifactAnnotationAccess: vi.fn(),
    setArtifactAnnotationMode: vi.fn(), requestArtifactLaunch: vi.fn(), revokeArtifactOpenBinding: vi.fn(),
    sendArtifactAnnotations: vi.fn(), uploadFile: vi.fn(),
  },
  getAuthRevision: () => 1,
  resolveMediaURL: url => url,
}));
vi.mock('../gateway-annotations', async importOriginal => ({
  ...(await importOriginal()),
  normalizeArtifactOpenBinding: value => value,
  artifactOpenBindingUsable: value => Boolean(value),
  normalizeGatewayAnnotations: value => value,
}));
const app = { id: 'lesson', title: '课堂', viewerURL: 'https://artifact.catsco.cc/lesson/' };
let container;
let root;
function defer() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
const button = text => [...document.querySelectorAll('button')].find(node => node.textContent === text);
const click = node => act(async () => node.click());
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  api.getArtifactReviewAccess.mockResolvedValue({ status: 'owner' });
  api.getArtifactAnnotationConversation.mockResolvedValue({ messages: [] });
  api.revokeArtifactOpenBinding.mockResolvedValue({});
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.resetAllMocks();
});

test('ignores a pre-save permission read, including members, and still writes the reverse change', async () => {
  const stale = defer();
  api.getArtifactAnnotationMembers.mockResolvedValueOnce({ mode: 'approval', members: [] })
    .mockReturnValueOnce(stale.promise).mockResolvedValueOnce({ mode: 'open', members: [] })
    .mockResolvedValueOnce({ mode: 'approval', members: [] });
  api.setArtifactAnnotationMode.mockResolvedValue({});
  await act(async () => root.render(<ArtifactAnnotationPermissions app={app} onClose={() => {}} />));
  await act(async () => window.dispatchEvent(new Event('focus')));
  await click(button('无需审批'));
  await act(async () => stale.resolve({ mode: 'approval', members: [{ name: 'old', status: 'pending', viewer_uid: 77 }] }));
  expect(button('无需审批').getAttribute('aria-pressed')).toBe('true');
  expect(document.body.textContent).not.toContain('old');
  expect(button('复制批注链接').disabled).toBe(false);
  await click(button('需要审批'));
  expect(api.setArtifactAnnotationMode.mock.calls).toEqual([['lesson', 'open'], ['lesson', 'approval']]);
});

test('joins a slow permission write across dialog close and reopen without stale copy actions', async () => {
  const write = defer();
  const lookup = defer();
  api.getArtifactAnnotationMembers.mockReturnValueOnce(lookup.promise).mockResolvedValue({ mode: 'approval', members: [] });
  api.setArtifactAnnotationMode.mockReturnValueOnce(write.promise);
  await act(async () => root.render(<ArtifactReviewViewer app={app} />));
  await click(button('批注权限'));
  expect(button('复制链接').disabled).toBe(true);
  await act(async () => lookup.resolve({ mode: 'open', members: [] }));
  await click(button('需要审批'));
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await click(button('批注权限'));
  expect(button('需要审批').disabled).toBe(true);
  expect(button('复制链接').disabled).toBe(true);
  await act(async () => write.resolve({ mode: 'approval' }));
  expect(button('需要审批').getAttribute('aria-pressed')).toBe('true');
  expect(api.setArtifactAnnotationMode).toHaveBeenCalledTimes(1);
});

test('allows closing a pending review application without submitting the request twice', async () => {
  const write = defer();
  api.getArtifactReviewAccess.mockResolvedValue({ status: 'none' });
  api.changeArtifactAnnotationAccess.mockReturnValueOnce(write.promise);
  await act(async () => root.render(<ArtifactReviewViewer app={app} />));
  await click(button('申请批注'));
  await click(button('提交申请'));
  await click(button('关闭'));
  await click(button('申请提交中…'));
  expect(button('正在提交…').disabled).toBe(true);
  await act(async () => write.resolve({ status: 'pending' }));
  expect(api.changeArtifactAnnotationAccess).toHaveBeenCalledTimes(1);
  expect(container.textContent).toContain('待审批');
});

test('review history associates a crop with its comment even when the first selection is text-only', async () => {
  api.getArtifactAnnotationConversation.mockResolvedValue({ messages: [{
    id: 6, content: '一起改', annotation_comments: ['调整标题', '移动按钮'],
    content_blocks: [{ type: 'image', payload: { annotation_index: 2, screenshot_role: 'crop',
      name: 'gateway-crop.jpg', url: '/uploads/images/crop.jpg' } }],
  }] });
  await act(async () => root.render(<ArtifactReviewViewer app={app} />));
  await click(button('批注记录'));
  const rows = container.querySelectorAll('[aria-label="应用批注记录"] ol > li > ol > li');
  expect(rows).toHaveLength(2);
  expect(rows[0].textContent).toBe('1. 调整标题');
  expect(rows[1].textContent).toContain('2. 移动按钮');
  expect(rows[1].querySelector('a').textContent).toBe('选区截图');
  expect(rows[1].querySelector('a').getAttribute('href')).toBe('/uploads/images/crop.jpg');
});

test('accepts 6.8s conversation reads and retains the reply across a polling error', async () => {
  vi.useFakeTimers();
  api.getArtifactAnnotationConversation.mockImplementation(() => new Promise(resolve =>
    setTimeout(() => resolve({ messages: [{ from_agent: true, id: 5, content: '已经完成' }] }), 6800)));
  await act(async () => root.render(<ArtifactReviewViewer app={app} />));
  await click(button('批注记录'));
  const count = api.getArtifactAnnotationConversation.mock.calls.length;
  await act(async () => vi.advanceTimersByTimeAsync(6100));
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(api.getArtifactAnnotationConversation).toHaveBeenCalledTimes(count);
  await act(async () => vi.advanceTimersByTimeAsync(701));
  expect(container.textContent).toContain('已经完成');
  api.getArtifactAnnotationConversation.mockRejectedValueOnce(new Error('timeout'));
  await act(async () => vi.advanceTimersByTimeAsync(6100));
  expect(button('重试读取批注记录')).toBeTruthy();
  expect(container.textContent).toContain('已经完成');
});

test('the composer yields its area only while targeting and keeps the same draft on selection and Escape', async () => {
  const origin = new URL(app.viewerURL).origin;
  const open = { open_ref: 'abc', app_id: app.id, app_origin: origin, agent_uid: 42, topic_id: 'review' };
  api.requestArtifactLaunch.mockResolvedValue({ open_binding: open });
  const sessions = new Map([[app.id, { drafts: [], input: '保留要求', pending: 0 }]]);
  await act(async () => root.render(<ArtifactReviewViewer app={app} reviewDrafts={sessions} />));
  const body = container.querySelector('.cc-app-review-body');
  const dock = body.querySelector('.cc-app-review-dock');
  const source = body.querySelector('iframe').contentWindow;
  const posted = vi.spyOn(source, 'postMessage').mockImplementation(() => {});
  await click(container.querySelector('[aria-label="批注应用"]'));
  const [{ session_id, request_id, contract_version }] = posted.mock.calls[0];
  const emit = (type, extra = {}) => act(async () => window.dispatchEvent(new MessageEvent('message', {
    origin, source, data: { type: 'catsco.gateway.annotation.' + type + '.v1', session_id, contract_version,
      page: { path: '/lesson/' }, ...extra },
  })));
  await emit('ready', { request_id, capabilities: ['region', 'element'] });
  expect(body.hasAttribute('data-selecting')).toBe(true);
  await emit('target', { selection: { id: 'target', kind: 'region', label: '日期', target: {
    rect: { x: 0.3, y: 0.4, width: 0.5, height: 0.5 }, coordinate_space: 'viewport',
    viewport: { width: 1000, height: 800, scroll_x: 0, scroll_y: 0 },
  } } });
  expect(body.hasAttribute('data-selecting')).toBe(false);
  await click(document.querySelector('[aria-label="取消批注"]'));
  expect(body.hasAttribute('data-selecting')).toBe(true);
  await emit('mode', { mode: 'off' });
  expect(body.hasAttribute('data-selecting')).toBe(false);
  expect(body.querySelector('.cc-app-review-dock')).toBe(dock);
  expect(dock.querySelector('textarea').value).toBe('保留要求');
  posted.mockRestore();
});

test('warns before reload for unsent app work even after leaving the viewer, scoped to the current account', async () => {
  function Shell({ sessions }) {
    useAppReviewUnload(sessions);
    return null;
  }
  const sessions = new Map();
  const warned = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  await act(async () => root.render(<Shell sessions={sessions} />));
  sessions.set('sent', { drafts: [], input: '  ', pending: 9 });
  expect(warned()).toBe(false);
  sessions.set('second', { comment: '修改日期' });
  expect(warned()).toBe(true);
  sessions.set('second', { drafts: [{ body: '修改日期' }] });
  expect(warned()).toBe(true);
  sessions.set('second', { input: '其他要求' });
  expect(warned()).toBe(true);
  await act(async () => root.render(<Shell sessions={new Map()} />));
  expect(warned()).toBe(false);
});

test('automatically resumes a 429 upload in the review viewer without sending any draft early', async () => {
  vi.useFakeTimers();
  const origin = new URL(app.viewerURL).origin;
  const open = { open_ref: 'abc', app_id: app.id, app_origin: origin, agent_uid: 42, topic_id: 'review' };
  api.requestArtifactLaunch.mockResolvedValue({ open_binding: open });
  api.sendArtifactAnnotations.mockResolvedValueOnce({ id: 6 });
  const screenshot = { role: 'crop', mime_type: 'image/jpeg', width: 20, height: 10, data_url: 'data:image/jpeg;base64,/9j/2Q==' };
  const drafts = [1, 2].map(number => ({ number, id: String(number), body: '位置' + number,
    selection: { id: String(number), agentUid: 42, topicId: 'review', origin } }));
  drafts[1].capture = { screenshots: [screenshot] };
  const session = { drafts, input: '一起改', pending: 0 };
  api.uploadFile.mockRejectedValueOnce({ status: 429, data: { retry_after_seconds: 1 } })
    .mockResolvedValueOnce({ file_key: 'crop.jpg', url: '/uploads/images/crop.jpg', size: 4 });
  await act(async () => root.render(<ArtifactReviewViewer app={app} reviewDrafts={new Map([[app.id, session]])} />));
  await click(container.querySelector('[aria-label="发送批注"]'));
  await act(async () => vi.advanceTimersByTimeAsync(999));
  expect(api.uploadFile).toHaveBeenCalledTimes(1);
  expect(api.sendArtifactAnnotations).not.toHaveBeenCalled();
  expect(session.drafts.map(draft => draft.id)).toEqual(['1', '2']);
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(api.uploadFile).toHaveBeenCalledTimes(2);
  const sent = api.sendArtifactAnnotations.mock.calls.map(([body]) => body);
  expect(sent).toHaveLength(1);
  expect(sent[0].gateway_annotations.annotations.map(note => note.id)).toEqual(['1', '2']);
  expect(sent[0].content_blocks[1].payload).toMatchObject({ annotation_id: '2', file_key: 'crop.jpg' });
  expect(session.drafts).toEqual([]);
});

test('retries the same batch with its common instruction and message ID', async () => {
  const origin = 'https://artifact.catsco.cc';
  const open = { open_ref: 'abc', app_id: app.id, app_origin: origin, agent_uid: 42, topic_id: 'review' };
  api.requestArtifactLaunch.mockResolvedValue({ open_binding: open });
  api.sendArtifactAnnotations.mockRejectedValueOnce(new Error('发送失败')).mockResolvedValueOnce({ id: 7 });
  const drafts = [1, 2].map(number => ({ number, id: String(number), body: '位置' + number,
    selection: { id: String(number), agentUid: 42, topicId: 'review', origin } }));
  const session = { drafts, input: '一起改', pending: 0 };
  await act(async () => root.render(<ArtifactReviewViewer app={app} reviewDrafts={new Map([[app.id, session]])} />));
  const send = container.querySelector('[aria-label="发送批注"]');
  await click(send);
  expect(container.textContent).toContain('已保留 2 条批注');
  expect(container.textContent).toContain('批注 2');
  expect(session.input).toBe('一起改');
  await click(button('重试'));
  const sent = api.sendArtifactAnnotations.mock.calls.map(([body]) => body);
  expect(sent).toHaveLength(2);
  expect(sent[0].gateway_annotations.annotations.map(note => note.id)).toEqual(['1', '2']);
  expect(sent[0].content).toBe('一起改');
  expect(sent[1]).toEqual(sent[0]);
  expect(session.drafts).toEqual([]);
  expect(session.input).toBe('');
});

test('refreshes only the active Artifact iframe, retiring active annotation bindings while keeping staged drafts', async () => {
  const origin = new URL(app.viewerURL).origin;
  const open = { open_ref: 'open-1', app_id: app.id, app_origin: origin, agent_uid: 42, topic_id: 'review' };
  api.requestArtifactLaunch.mockResolvedValueOnce({ open_binding: open });
  const stagedDraft = {
    number: 1,
    id: 'draft-1',
    body: '已保存批注',
    selection: { id: 'draft-1', agentUid: 42, topicId: 'review', origin },
  };
  const session = { drafts: [stagedDraft], input: '保留修改说明', pending: 0 };
  await act(async () => root.render(<ArtifactReviewViewer app={app} reviewDrafts={new Map([[app.id, session]])} />));

  const body = container.querySelector('.cc-app-review-body');
  const firstFrame = body.querySelector('iframe');
  const source = firstFrame.contentWindow;
  const posted = vi.spyOn(source, 'postMessage').mockImplementation(() => {});

  await click(container.querySelector('[aria-label="批注应用"]'));
  const [{ session_id, request_id, contract_version }] = posted.mock.calls[0];
  await act(async () => window.dispatchEvent(new MessageEvent('message', {
    origin,
    source,
    data: {
      type: 'catsco.gateway.annotation.ready.v1',
      session_id,
      contract_version,
      request_id,
      capabilities: ['region', 'element'],
      page: { path: '/lesson/' },
    },
  })));
  expect(body.hasAttribute('data-selecting')).toBe(true);

  const nextLaunch = defer();
  api.requestArtifactLaunch.mockReturnValueOnce(nextLaunch.promise);
  const refreshBtn = container.querySelector('[aria-label="刷新应用"]');
  await click(refreshBtn);

  expect(refreshBtn.disabled).toBe(true);
  expect(refreshBtn.getAttribute('aria-busy')).toBe('true');
  expect(refreshBtn.querySelector('.is-spinning')).toBeTruthy();
  expect(body.hasAttribute('data-selecting')).toBe(false);
  expect(api.revokeArtifactOpenBinding).toHaveBeenCalledWith('open-1');
  expect(api.requestArtifactLaunch).toHaveBeenLastCalledWith({ app: 'lesson' });

  await act(async () => nextLaunch.resolve({ launch_url: 'https://artifact.catsco.cc/_launch/lesson?code=fresh' }));

  const reloadedFrame = body.querySelector('iframe');
  expect(reloadedFrame).not.toBe(firstFrame);
  expect(reloadedFrame.src).toBe('https://artifact.catsco.cc/_launch/lesson?code=fresh');
  expect(refreshBtn.disabled).toBe(false);
  expect(session.drafts).toEqual([stagedDraft]);
  expect(body.querySelector('.cc-app-review-dock textarea').value).toBe('保留修改说明');
  posted.mockRestore();
});

test('keeps the current Artifact frame mounted when a refresh fails and recovers on retry', async () => {
  await act(async () => root.render(<ArtifactReviewViewer app={app} />));
  const initialFrame = container.querySelector('iframe');

  api.requestArtifactLaunch.mockRejectedValueOnce(new Error('gateway_offline'));
  await click(container.querySelector('[aria-label="刷新应用"]'));

  expect(container.querySelector('iframe')).toBe(initialFrame);
  expect(initialFrame.src).toBe('https://artifact.catsco.cc/lesson/');
  expect(container.textContent).toContain('暂时无法刷新应用，请重试。');

  api.requestArtifactLaunch.mockResolvedValueOnce({
    launch_url: 'https://artifact.catsco.cc/_launch/lesson?code=retry-ok',
  });
  await click(container.querySelector('[aria-label="刷新应用"]'));

  expect(container.textContent).not.toContain('暂时无法刷新应用，请重试。');
  expect(container.querySelector('iframe')).not.toBe(initialFrame);
  expect(container.querySelector('iframe').src).toBe('https://artifact.catsco.cc/_launch/lesson?code=retry-ok');
});

test('prevents refresh and annotation handshake from racing while either operation is in flight', async () => {
  const pendingRefresh = defer();
  api.requestArtifactLaunch.mockReturnValueOnce(pendingRefresh.promise);
  await act(async () => root.render(<ArtifactReviewViewer app={app} />));

  const annotateBtn = container.querySelector('[aria-label="批注应用"]');
  const refreshBtn = container.querySelector('[aria-label="刷新应用"]');

  await click(refreshBtn);
  expect(refreshBtn.disabled).toBe(true);
  expect(annotateBtn.disabled).toBe(true);

  await act(async () => pendingRefresh.resolve({ launch_url: 'https://artifact.catsco.cc/_launch/lesson?code=done' }));
  expect(refreshBtn.disabled).toBe(false);
  expect(annotateBtn.disabled).toBe(false);

  const pendingBinding = defer();
  api.requestArtifactLaunch.mockReturnValueOnce(pendingBinding.promise);
  await click(annotateBtn);
  expect(annotateBtn.disabled).toBe(true);
  expect(refreshBtn.disabled).toBe(true);

  await act(async () => pendingBinding.resolve({}));
  expect(refreshBtn.disabled).toBe(false);
});
