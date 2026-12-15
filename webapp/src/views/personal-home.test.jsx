import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import PersonalWorkbenchApp from './personal-workbench-app';
import { api } from '../api';
import { appKey } from './app-favorites';

const notify = vi.hoisted(() => vi.fn());
const dismissToast = vi.hoisted(() => vi.fn());
const more = vi.hoisted(() => vi.fn());
const pending = vi.hoisted(() => []);
vi.mock('../components/feedback-system', () => ({ useFeedback: () => ({ notify, dismissToast }) }));
vi.mock('../api', () => ({
  api: { openPersonalWorkbench: vi.fn(), getMe: vi.fn(), savePersonalWorkbench: vi.fn() },
  getAuthRevision: () => 1, getToken: () => 'test', isCurrentAuthSession: () => true,
}));
vi.mock('../widgets/chat-message', () => ({ previewFileDescriptor: () => null }));
vi.mock('../widgets/cloud-artifacts-panel', () => ({}));
vi.mock('./messages-view', () => ({}));
vi.mock('./agent-profile-view', () => ({ default: () => null }));
vi.mock('./artifact-review-viewer', () => ({ default: () => null }));
vi.mock('./personal-home-file-thumbnail', () => ({ default: () => null }));
vi.mock('./personal-home-content', () => ({
  homeURL: value => value,
  usePersonalHomeContent: () => ({
    agents: [], more,
    files: { items: [
      { id: 'file:image', section: 'image', title: '课堂.png', url: '/picture' },
      { id: 'file:doc', section: 'file', title: '课堂.md', url: '/document' },
    ], pending },
    apps: {
      items: [{ id: 'app:demo', appId: 'demo', section: 'app', title: '教学成果展示' }],
      shared: [{ id: 'app:other', appId: 'other', section: 'app', title: '共享看板' }],
    },
  }),
}));

let container;
let root;
const user = { uid: 10, display_name: '测试' };
const response = (favoriteIds = []) => ({ app: { id: 'home', revision: 1, definition: { favoriteIds } } });
const render = props => act(async () => root.render(<PersonalWorkbenchApp user={user} {...props} />));
const byText = text => [...container.querySelectorAll('button')].find(button => button.textContent === text);
const click = text => act(async () => byText(text).click());
const titles = () => [...container.querySelectorAll('.cc-personal-item-copy strong')].map(node => node.textContent);
const favoritesKey = 'catsco.apps.favorites.10';

beforeEach(() => {
  window.dispatchEvent(new Event('cc:auth-changed'));
  localStorage.clear();
  sessionStorage.clear();
  vi.resetAllMocks();
  pending.length = 0;
  api.openPersonalWorkbench.mockResolvedValue(response());
  api.getMe.mockRejectedValue(new Error('offline'));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

test('favorites distinguish pending, unavailable, cached and confirmed-empty data', async () => {
  let fail;
  api.openPersonalWorkbench.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }))
    .mockResolvedValueOnce(response(['file:image']));
  await render();
  await click('收藏');
  expect(container.textContent).toContain('正在读取收藏');
  expect(container.querySelector('.cc-personal-empty')).toBeNull();
  await act(async () => fail(new Error('offline')));
  expect(container.textContent).toContain('暂时无法同步图片和文件收藏');
  expect(container.querySelector('.cc-personal-empty')).toBeNull();
  await click('重试');
  expect(titles()).toEqual(['课堂.png']);
  await act(async () => root.render(null));
  let resolve;
  api.openPersonalWorkbench.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  await render();
  expect(titles()).toEqual(['课堂.png']);
  await act(async () => resolve(response()));
  expect(titles()).toEqual([]);
  expect(container.querySelector('.cc-personal-empty')).toBeTruthy();
});

test('only the guided visit returns to the tour, even if settings are delayed', async () => {
  const onFinishGuide = vi.fn();
  api.openPersonalWorkbench.mockImplementationOnce(() => new Promise(() => {}));
  await render({ guidedVisit: true, onFinishGuide });
  await click('知道了');
  expect(onFinishGuide).toHaveBeenCalledTimes(1);
  await act(async () => root.render(null));
  await render({ onFinishGuide });
  expect(byText('知道了')).toBeUndefined();
});

test('leaving favorites clears success feedback and signing out discards the settings snapshot', async () => {
  api.savePersonalWorkbench.mockResolvedValue(response(['file:image']));
  notify.mockReturnValue('favorite-toast');
  await render();
  await act(async () => container.querySelector('[aria-label="收藏 课堂.png"]').click());
  pending.push('older');
  await click('收藏');
  expect(titles()).toEqual(['课堂.png']);
  expect(more).not.toHaveBeenCalled();
  await act(async () => root.render(null));
  expect(dismissToast).toHaveBeenCalledWith('favorite-toast');
  window.dispatchEvent(new Event('cc:auth-changed'));
  api.openPersonalWorkbench.mockImplementationOnce(() => new Promise(() => {}));
  await render();
  expect(titles()).toEqual([]);
  expect(container.textContent).toContain('正在读取收藏');
});

test('starred apps share catalogue storage, never saving app IDs in media settings', async () => {
  localStorage.setItem(favoritesKey, JSON.stringify([appKey({ id: 'demo' }), appKey({ id: 'other' })]));
  await render();
  await click('应用');
  expect(titles()).toEqual(['教学成果展示']);
  await click('收藏');
  expect(titles()).toEqual(['教学成果展示', '共享看板']);
  await act(async () => container.querySelector('[aria-label="取消收藏 教学成果展示"]').click());
  expect(titles()).toEqual(['共享看板']);
  expect(JSON.parse(localStorage.getItem(favoritesKey))).toEqual([appKey({ id: 'other' })]);
  await click('应用');
  await act(async () => container.querySelector('[aria-label="收藏 教学成果展示"]').click());
  expect(JSON.parse(localStorage.getItem(favoritesKey))).toContain(appKey({ id: 'demo' }));
  expect(api.savePersonalWorkbench).not.toHaveBeenCalled();
});

test('search starts in the selected category and clearing preserves the last explicit choice', async () => {
  await render();
  await click('文件');
  const search = value => act(async () => Simulate.change(container.querySelector('input[type=search]'), { target: { value } }));
  await search('课堂');
  expect(titles()).toEqual(['课堂.md']);
  await click('图片');
  await act(async () => container.querySelector('[aria-label="清除搜索"]').click());
  expect(titles()).toEqual(['课堂.png']);
  await search('教学');
  expect(titles()).toEqual([]);
  await click('搜索全部');
  expect(titles()).toEqual(['教学成果展示']);
});
