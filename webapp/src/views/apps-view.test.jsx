import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getArtifactAnnotationAccess: vi.fn(),
  getMyBots: vi.fn(),
  listArtifactApps: vi.fn(),
  requestArtifactLaunch: vi.fn(),
  updateArtifactApp: vi.fn(),
  uploadFile: vi.fn(),
}));

vi.mock('../api', () => ({
  api: mocks,
  getAuthRevision: () => 1,
}));

import AppsView, { isNewApplication } from './apps-view';

describe('AppsView', () => {
  let container;
  let root;

  beforeEach(() => {
    globalThis.localStorage?.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    mocks.getMyBots.mockResolvedValue({
      bots: [{
        uid: 42,
        display_name: '中国传统文化分析顾问',
        role: '中国通信院',
        description: '面向外国友人，包含唐诗宋词元曲、四书五经。',
        relation: 'owner',
        is_owner: true,
      }, { uid: 43, display_name: '开发者', relation: 'friend' },
      { uid: 99, display_name: '陌生 Agent', relation: 'public' }],
    });
    mocks.listArtifactApps.mockImplementation(async (uid) => uid === '43' ? {
      apps: [{ id: 'friend-demo', title: '好友应用', url: 'https://artifact.catsco.cc/friend-demo/', updated_at: '2026-09-28T08:00:00Z' }],
    } : {
      apps: [{
        id: 'saturday-demo',
        can_manage: true,
        title: 'Saturday 演示应用',
        url: 'https://artifact.catsco.cc/saturday-demo/',
        updated_at: '2026-09-17T08:36:11.972Z',
      }],
    });
    mocks.requestArtifactLaunch.mockResolvedValue({
      launch_url: 'https://artifact.catsco.cc/_launch/saturday-demo?code=one-time',
    });
    mocks.getArtifactAnnotationAccess.mockResolvedValue({ status: 'none' });
  });

  afterEach(() => {
    root.unmount();
    container.remove();
    window.history.replaceState(null, '', '/');
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  const titles = () => [...container.querySelectorAll('.cc-app-card-heading-copy strong')].map((node) => node.textContent);

  test('keeps legacy Artifact URLs out of the new Applications page', () => {
    expect(isNewApplication({ url: 'https://artifact.catsco.cc/new-app/' })).toBe(true);
    expect(isNewApplication({ urls: ['https://artifact.catsco.cn/new-app/'] })).toBe(true);
    expect(isNewApplication({ url: 'https://agent-1071.artifacts.catsco.fun:19991/artifacts/old-app/latest/' })).toBe(false);
    expect(isNewApplication({ id: 'missing-url' })).toBe(false);
  });

  test('shows an owner-scoped application once, under the Agent that published it', async () => {
    // Missing owner IDs require separate windows, which can still overlap.
    mocks.listArtifactApps.mockImplementation(async () => ({
      apps: [
        { id: 'shared-board', title: '共享看板', agent: '42', url: 'https://artifact.catsco.cc/shared-board/', updated_at: '2026-09-17T08:00:00Z' },
        { id: 'friend-board', title: '好友看板', agent: '43', url: 'https://artifact.catsco.cc/friend-board/', updated_at: '2026-09-18T08:00:00Z' },
      ],
    }));
    await act(async () => { root.render(<AppsView user={{ uid: 7 }} />); });
    expect(titles().filter((title) => title === '共享看板')).toHaveLength(1);
    expect(titles().filter((title) => title === '好友看板')).toHaveLength(1);
  });

  test('loads one window per known owner, keeping publisher filters, direct apps and permissions', async () => {
    mocks.getMyBots.mockResolvedValue({ bots: [
      { uid: 41, owner_id: 7, relation: 'owner', display_name: 'A' },
      { uid: 42, owner_id: '7', relation: 'owner', display_name: 'B' },
      { uid: 43, owner_id: 8, relation: 'friend', display_name: 'C' },
      { uid: 44, owner_id: 8, relation: 'friend', display_name: 'D' },
    ] });
    const card = agent => ({ id: agent, title: agent, agent, url: 'https://artifact.catsco.cc/' + agent });
    mocks.listArtifactApps.mockImplementation(async uid => ({ apps: uid === '41'
      ? [card('7'), card('42'), { ...card('43'), can_manage: true, owner_uid: '7' }]
      : [card('44')] }));
    await act(async () => root.render(<AppsView user={{ uid: 7 }} />));
    expect(mocks.listArtifactApps.mock.calls.map(([id]) => id)).toEqual(['41', '43']);
    expect(titles()).toHaveLength(4);
    expect(container.textContent).toContain('我创建的');
    expect(container.querySelectorAll('.cc-app-card-menu')).toHaveLength(1);
    await selectAgent('B');
    expect(titles()).toEqual(['42']);
    await selectAgent('D');
    expect(titles()).toEqual(['44']);
    // Published before the Agent moved to another owner.
    await selectAgent('C');
    expect(titles()).toEqual(['43']);
    mocks.listArtifactApps.mockImplementation(async () => ({ apps: [] }));
    await act(async () => container.querySelector('.cc-apps-refresh').click());
    expect(titles()).toEqual([]);
  });

  test.each([false, true])('includes my directory without an owned Agent (friends present=%s)', async hasFriend => {
    const friend = { uid: 43, display_name: '开发者', relation: 'friend', owner_id: 8 };
    mocks.getMyBots.mockResolvedValue({ bots: hasFriend ? [friend] : [] });
    const original = mocks.listArtifactApps.getMockImplementation();
    mocks.listArtifactApps.mockImplementation(async uid => uid !== '7' ? original(uid) : { apps: [{
      agent: '7', id: 'mine', can_manage: true, visibility: 'private', url: 'https://artifact.catsco.cc/mine/',
    }] });
    await act(async () => root.render(<AppsView user={{ uid: 7 }} />));
    expect(mocks.listArtifactApps).toHaveBeenCalledWith('7', { signal: expect.any(AbortSignal) });
    expect(titles()).toEqual(hasFriend ? ['好友应用', 'mine'] : ['mine']);
    expect(container.textContent).toContain('我创建的');
    await act(async () => container.querySelector('.cc-apps-scope button:last-child').click());
    expect(titles()).toEqual(['mine']);
    if (hasFriend) {
      await selectAgent('开发者');
      expect(titles()).toEqual([]);
    }
  });

  test('a fresh overlapping result survives removal of another directory’s cached copy', async () => {
    const card = { agent: '43', id: 'board', title: '旧看板', url: 'https://artifact.catsco.cc/board/' };
    mocks.listArtifactApps.mockImplementation(async uid => ({ apps: uid === '42' ? [card] : [] }));
    await act(async () => root.render(<AppsView user={{ uid: 7 }} />));
    expect(titles()).toEqual(['旧看板']);
    let deny;
    mocks.listArtifactApps.mockImplementation(uid => uid === '42'
      ? new Promise((_, reject) => { deny = reject; })
      : Promise.resolve({ apps: [{ ...card, title: '新看板' }] }));
    await act(async () => container.querySelector('.cc-apps-refresh').click());
    expect(titles()).toEqual(['新看板']);
    await act(async () => deny({ status: 403 }));
    expect(titles()).toEqual(['新看板']);
  });

  test('retains cached results on broken 200 responses but respects valid empty lists', async () => {
    await act(async () => root.render(<AppsView user={{ uid: 7 }} />));
    const cards = titles();
    const refresh = () => act(async () => container.querySelector('.cc-apps-refresh').click());
    mocks.getMyBots.mockResolvedValueOnce({});
    await refresh();
    expect(titles()).toEqual(cards);
    expect(container.querySelector('.cc-apps-refresh-notice')).toBeTruthy();
    mocks.listArtifactApps.mockResolvedValue({});
    await refresh();
    expect(titles()).toEqual(cards);
    expect(container.querySelector('.cc-apps-refresh-notice')).toBeTruthy();
    mocks.listArtifactApps.mockResolvedValue({ apps: [] });
    await refresh();
    expect(titles()).toEqual([]);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  test('the roster retries transient errors and keeps cached cards in place on failure', async () => {
    vi.useFakeTimers();
    const header = document.createElement('div');
    const viewStateRef = { current: null };
    const render = () => root.render(<AppsView user={{ uid: 7 }} embedded headerControlsContainer={header} viewStateRef={viewStateRef} />);
    await act(async () => render());
    await act(async () => root.render(null));
    mocks.getMyBots.mockRejectedValueOnce({ status: 503 }).mockRejectedValueOnce({ status: 503 });
    await act(async () => render());
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(mocks.getMyBots).toHaveBeenCalledTimes(3);
    expect(titles()).toHaveLength(2);
    expect(container.querySelector('.cc-apps-state.is-error')).toBeNull();
    expect(header.querySelector('[role="alert"]').textContent).toContain('已保留上次结果');
    await act(async () => header.querySelector('[role="alert"] button').click());
    expect(mocks.getMyBots).toHaveBeenCalledTimes(4);
    expect(header.querySelector('[role="alert"]')).toBeNull();
  });

  test.each([400, 404])('clears denied cards when agent_forbidden is returned with status %s', async status => {
    await act(async () => root.render(<AppsView user={{ uid: 7 }} />));
    mocks.listArtifactApps.mockRejectedValue({ status, data: { error: 'agent_forbidden' } });
    await act(async () => container.querySelector('.cc-apps-refresh').click());
    expect(titles()).toEqual([]);
    expect(container.querySelector('[role="alert"]')).toBeTruthy();
  });

  test('retries a transient failure through a sibling window without changing publisher attribution', async () => {
    vi.useFakeTimers();
    mocks.getMyBots.mockResolvedValue({ bots: Array.from({ length: 5 }, (_, n) => ({
      uid: 41 + n, relation: 'friend', owner_id: 8, display_name: 'Agent ' + n,
    })) });
    mocks.listArtifactApps.mockResolvedValueOnce({ apps: [] })
      .mockRejectedValueOnce({ status: 502 })
      .mockResolvedValueOnce({ apps: [{ agent: '45', id: 'five', url: 'https://artifact.catsco.cc/five/' }] });
    await act(async () => root.render(<AppsView user={{ uid: 7 }} />));
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(mocks.listArtifactApps.mock.calls.map(([id]) => id)).toEqual(['7', '41', '42']);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    await selectAgent('Agent 4');
    expect(titles()).toEqual(['five']);
  });

  test('a forbidden window does not suppress other accessible Agents with the same owner', async () => {
    mocks.getMyBots.mockResolvedValue({ bots: [
      { uid: 42, relation: 'friend', owner_id: 8, display_name: 'A' },
      { uid: 43, relation: 'friend', owner_id: 8, display_name: 'B' },
    ] });
    mocks.listArtifactApps.mockResolvedValueOnce({ apps: [] }).mockRejectedValueOnce({ status: 403 });
    await act(async () => root.render(<AppsView user={{ uid: 7 }} />));
    expect(mocks.listArtifactApps.mock.calls.map(([id]) => id)).toEqual(['7', '42', '43']);
    expect(titles()).toEqual(['好友应用']);
    expect(container.querySelector('[role="alert"]').textContent).toContain('1 个助手');
  });

  test('only uses an authenticated publisher query for a friend with unavailable ownership', async () => {
    vi.useFakeTimers();
    mocks.getMyBots.mockResolvedValue({ bots: [{ uid: 43, relation: 'friend' }] });
    mocks.listArtifactApps.mockResolvedValueOnce({ apps: [] })
      .mockRejectedValueOnce({ status: 503, data: { error: 'artifact_management_unavailable' } });
    await act(async () => root.render(<AppsView user={{ uid: 7 }} />));
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(mocks.listArtifactApps).toHaveBeenLastCalledWith('43', { agentCatalog: true, signal: expect.any(AbortSignal) });
    expect(titles()).toEqual(['好友应用']);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  test('keeps partial failures in the toolbar, even with empty favorites, and retries only missing cards', async () => {
    vi.useFakeTimers();
    const header = document.createElement('div');
    const original = mocks.listArtifactApps.getMockImplementation();
    const bots = Array.from({ length: 6 }, (_, n) => ({ uid: 42 + n, relation: n ? 'friend' : 'owner', owner_id: n ? 100 + n : 7 }));
    mocks.getMyBots.mockResolvedValue({ bots });
    mocks.listArtifactApps.mockImplementation(async uid => {
      if (uid === '42') return original(uid);
      throw Object.assign(new Error('temporary'), { status: 503 });
    });
    await act(async () => root.render(<AppsView user={{ uid: 7 }} embedded headerControlsContainer={header} />));
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    expect(titles()).toEqual(['Saturday 演示应用']);
    expect(header.firstElementChild.textContent).toContain('5 个助手未刷新');
    expect(container.querySelector('.cc-apps-state.is-error')).toBeNull();
    expect(mocks.listArtifactApps).toHaveBeenCalledTimes(11);
    await act(async () => header.querySelector('button[aria-pressed]').click());
    expect(container.textContent).toContain('还没有收藏');
    expect(header.querySelector('[role="alert"]')).toBeTruthy();
    mocks.listArtifactApps.mockImplementation(original);
    await act(async () => header.querySelector('[role="alert"] button').click());
    expect(header.querySelector('[role="alert"]')).toBeNull();
    expect(mocks.listArtifactApps.mock.calls.slice(11).map(([uid]) => uid).sort()).toEqual(['43', '44', '45', '46', '47']);
    expect(header.querySelector('[aria-pressed="true"]')).toBeTruthy();
  });

  test('limits concurrent reads and shares the Retry-After pause with queued requests', async () => {
    vi.useFakeTimers();
    const bots = Array.from({ length: 12 }, (_, n) => ({ uid: 41 + n, relation: n ? 'friend' : 'owner' }));
    mocks.getMyBots.mockResolvedValue({ bots });
    const pending = [];
    mocks.listArtifactApps.mockImplementation(() => new Promise(resolve => pending.push(resolve)));
    await act(async () => root.render(<AppsView user={{ uid: 7 }} />));
    expect(pending).toHaveLength(4);
    const [first, ...others] = pending;
    mocks.listArtifactApps.mockResolvedValue({ apps: [] });
    await act(async () => first(Promise.reject({ status: 429, retryAfter: '2', data: { retry_after_seconds: 1 } })));
    await act(async () => others.forEach(resolve => resolve({ apps: [] })));
    await act(async () => vi.advanceTimersByTimeAsync(1999));
    expect(mocks.listArtifactApps).toHaveBeenCalledTimes(4);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(mocks.listArtifactApps).toHaveBeenCalledTimes(13);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  test('does not fire the rest of the queue during an extended rate limit', async () => {
    mocks.getMyBots.mockResolvedValue({ bots: Array.from({ length: 12 }, (_, n) => ({ uid: 41 + n, relation: 'friend' })) });
    mocks.listArtifactApps.mockRejectedValue({ status: 429, retryAfter: '30' });
    await act(async () => root.render(<AppsView user={{ uid: 7 }} />));
    expect(mocks.listArtifactApps).toHaveBeenCalledTimes(4);
    expect(container.querySelector('[role="alert"] button')).toBeTruthy();
  });

  test('aborts in-flight requests and pending retries on account change', async () => {
    vi.useFakeTimers();
    mocks.listArtifactApps.mockRejectedValueOnce({ code: 'REQUEST_TIMEOUT' })
      .mockImplementationOnce(() => new Promise(() => {}));
    await act(async () => root.render(<AppsView user={{ uid: 7 }} />));
    const signals = mocks.listArtifactApps.mock.calls.map(([, options]) => options.signal);
    mocks.getMyBots.mockResolvedValue({ bots: [] });
    mocks.listArtifactApps.mockResolvedValue({ apps: [] });
    await act(async () => root.render(<AppsView user={{ uid: 8 }} />));
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(signals.every(signal => signal.aborted)).toBe(true);
    expect(mocks.listArtifactApps.mock.calls.map(([id]) => id).sort()).toEqual(['42', '43', '8']);
    expect(titles()).toEqual([]);
  });

  test('delays the loading motion for slow initial loading and replaces it with real cards', async () => {
    vi.useFakeTimers();
    let finish;
    const agents = { bots: [{ uid: 42, relation: 'owner' }] };
    mocks.getMyBots.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await act(async () => { root.render(<AppsView user={{ uid: 7 }} />); });
    expect(container.querySelector('.cc-apps-page').getAttribute('aria-busy')).toBe('true');
    expect(container.querySelector('[data-loading-kind="apps"]')).toBeNull();
    await act(async () => { vi.advanceTimersByTime(149); });
    expect(container.querySelector('[data-loading-kind="apps"]')).toBeNull();
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(container.querySelectorAll('.cc-load-stack-sheet')).toHaveLength(3);
    expect(container.querySelector('[data-loading-kind="apps"]').getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('.cc-loading-state button')).toBeNull();
    await act(async () => { finish(agents); });
    expect(container.querySelector('[data-loading-kind="apps"]')).toBeNull();
    expect(titles()).toHaveLength(1);
    expect(container.querySelector('.cc-apps-page').getAttribute('aria-busy')).toBe('false');
  });

  test('shows each Agent application as soon as its request resolves', async () => {
    const finishes = {};
    mocks.listArtifactApps.mockImplementation((uid) => new Promise((resolve) => { finishes[uid] = resolve; }));
    await act(async () => { root.render(<AppsView user={{ uid: 7 }} />); });
    expect(titles()).toEqual([]);
    expect(container.textContent).toContain('正在读取 2 个');

    await act(async () => finishes['43']({ apps: [{ id: 'first', title: '先到的应用', url: 'https://artifact.catsco.cc/first/' }] }));
    expect(titles()).toEqual(['先到的应用']);
    expect(container.textContent).toContain('已加载 1 个目录，正在读取 1 个');

    await act(async () => {
      finishes['42']({ apps: [{ id: 'second', title: '后到的应用', url: 'https://artifact.catsco.cc/second/' }] });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(titles()).toHaveLength(2);
    expect(titles()).toContain('先到的应用');
    expect(titles()).toContain('后到的应用');
    expect(container.querySelector('.cc-apps-loading-progress')).toBeNull();
  });

  test('never flashes the loading motion on a fast load', async () => {
    vi.useFakeTimers();
    await act(async () => { root.render(<AppsView user={{ uid: 7 }} />); });
    await act(async () => { vi.advanceTimersByTime(200); });
    expect(container.querySelector('[data-loading-kind="apps"]')).toBeNull();
    expect(titles()).toHaveLength(2);
  });

  test('keeps cards and count during refresh and updates without remounting the grid', async () => {
    vi.useFakeTimers();
    await act(async () => { root.render(<AppsView user={{ uid: 7 }} />); });
    const grid = container.querySelector('.cc-apps-results');
    const cards = titles();
    const finishes = [];
    mocks.listArtifactApps.mockImplementation(() => new Promise((resolve) => { finishes.push(resolve); }));
    await selectAgent('开发者');
    await act(async () => { container.querySelector('.cc-apps-refresh').click(); });
    await act(async () => { vi.advanceTimersByTime(200); });
    expect(titles()).toEqual([cards[0]]);
    expect(container.querySelector('.cc-apps-results')).toBe(grid);
    expect(container.querySelector('[data-loading-kind="apps"]')).toBeNull();
    expect(container.querySelector('.cc-apps-refresh .is-spinning')).toBeTruthy();
    await act(async () => { finishes.forEach((finish) => finish({ apps: [{ id: 'updated', title: 'Updated application', url: 'https://artifact.catsco.cc/updated/' }] })); });
    expect(titles()).toEqual(['Updated application']);
    expect(container.querySelector('.cc-apps-results')).toBe(grid);
    expect(container.querySelector('.cc-apps-refresh .is-spinning')).toBeNull();
  });

  test('replaces the initial loading motion with retry on failure and keeps existing cards on a failed refresh', async () => {
    vi.useFakeTimers();
    let reject;
    mocks.getMyBots.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
    await act(async () => { root.render(<AppsView user={{ uid: 7 }} />); });
    await act(async () => { vi.advanceTimersByTime(150); });
    expect(container.querySelector('[data-loading-kind="apps"]')).toBeTruthy();
    await act(async () => { reject(new Error('offline')); });
    expect(container.querySelector('[data-loading-kind="apps"]')).toBeNull();
    expect(container.querySelector('[role="alert"]')).toBeTruthy();
    await act(async () => { container.querySelector('[role="alert"] button').click(); });
    const cards = titles();
    expect(cards).toHaveLength(2);
    mocks.getMyBots.mockRejectedValueOnce(new Error('offline'));
    await act(async () => { container.querySelector('.cc-apps-refresh').click(); });
    expect(titles()).toEqual(cards);
    expect(container.querySelector('[role="alert"]')).toBeTruthy();
  });

  async function selectAgent(label) {
    await act(async () => { container.querySelector('[aria-label="选择 Agent"]').click(); });
    await act(async () => {
      [...document.querySelectorAll('[role="option"]')].find((node) => node.textContent.startsWith(label)).click();
    });
  }

  test('uses one filter panel with removable criteria and keeps the favorites shortcut independent', async () => {
    const header = document.createElement('div');
    container.before(header);
    try {
      await act(async () => root.render(<AppsView user={{ uid: 7 }} embedded headerControlsContainer={header} />));
      const favorites = header.querySelector('button[aria-pressed]');
      const filter = header.querySelector('.cc-library-filter > button');
      const panel = header.querySelector('.cc-library-filter-panel');
      expect(titles()).toHaveLength(2);
      expect(container.querySelector('.cc-apps-toolbar')).toBeNull();
      expect(panel.hidden).toBe(true);
      expect(container.querySelector('.cc-library-filter-chips')).toBeNull();

      await act(async () => container.querySelector('[aria-label="收藏 好友应用"]').click());
      await act(async () => favorites.click());
      expect(titles()).toEqual(['好友应用']);

      await act(async () => filter.click());
      expect(panel.hidden).toBe(false);
      const source = panel.querySelector('[aria-label="来源 Agent"]');
      await act(async () => source.click());
      const listbox = document.querySelector('[role="listbox"][aria-label="来源 Agent"]');
      const agentOption = [...listbox.querySelectorAll('[role="option"]')].find(option => option.textContent.includes('开发者'));
      await act(async () => {
        agentOption.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        agentOption.click();
      });
      expect(panel.hidden).toBe(false);
      expect(document.activeElement).toBe(source);
      expect(container.querySelector('[aria-label="清除来源 Agent 筛选 开发者"]')).toBeTruthy();
      const toggle = panel.querySelector('[role="switch"]');
      await act(async () => toggle.querySelector('span').click());
      expect(toggle.getAttribute('aria-checked')).toBe('true');
      expect(titles()).toEqual([]);
      expect(favorites.getAttribute('aria-pressed')).toBe('true');
      await act(async () => source.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
      expect(panel.hidden).toBe(true);
      expect(document.activeElement).toBe(filter);

      await act(async () => container.querySelector('.cc-apps-state .cc-apps-retry').click());
      expect(favorites.getAttribute('aria-pressed')).toBe('false');
      expect(container.querySelector('[aria-label="清除我可管理筛选"]')).toBeTruthy();
      expect(container.querySelector('[aria-label="清除来源 Agent 筛选 开发者"]')).toBeTruthy();
      await act(async () => favorites.click());
      await act(async () => container.querySelector('[aria-label="清除我可管理筛选"]').click());
      expect(titles()).toEqual(['好友应用']);
      await act(async () => container.querySelector('[aria-label="清除来源 Agent 筛选 开发者"]').click());
      expect(container.querySelector('.cc-library-filter-chips')).toBeNull();
      await act(async () => favorites.click());
      expect(titles()).toHaveLength(2);
    } finally {
      header.remove();
    }
  });

  test('defaults to 全部 and shows owned and friend apps newest first, never Agent cards', async () => {
    localStorage.setItem('catsco.skillhub.selectedBot.7', '42');
    await act(async () => {
      root.render(<AppsView user={{ uid: 7 }} />);
      await Promise.resolve();
    });

    expect(container.querySelector('.cc-agent-card')).toBeNull();
    expect(titles()).toEqual(['好友应用', 'Saturday 演示应用']);
    expect(container.querySelector('[aria-label="选择 Agent"]').textContent).toBe('全部 Agent');
    expect(mocks.listArtifactApps).toHaveBeenCalledWith('42', { agentWindow: true, signal: expect.any(AbortSignal) });
    expect(mocks.listArtifactApps).toHaveBeenCalledWith('43', { agentWindow: true, signal: expect.any(AbortSignal) });
    expect(mocks.listArtifactApps.mock.calls.map(([uid]) => uid)).not.toContain('99');
    expect(container.querySelector('.cc-app-card-heading-copy > span').textContent).toBe('开发者');
  });

  test('filters manageable apps using server permissions and intersects with Agent selection', async () => {
    await act(async () => { root.render(<AppsView user={{ uid: 7 }} />); });
    expect(container.querySelectorAll('.cc-app-card-menu')).toHaveLength(1);
    await act(async () => { [...container.querySelectorAll('.cc-apps-scope button')].find((button) => button.textContent === '我可管理').click(); });
    expect(titles()).toEqual(['Saturday 演示应用']);
    await selectAgent('开发者');
    expect(titles()).toEqual([]);
    expect(container.textContent).toContain('当前范围内没有可管理的应用');
    await selectAgent('全部');
    expect(titles()).toEqual(['Saturday 演示应用']);
  });

  async function openEditor() {
    await act(async () => { root.render(<AppsView user={{ uid: 7 }} />); });
    await act(async () => { container.querySelector('.cc-app-card-menu summary').click(); });
    await act(async () => { container.querySelector('.cc-app-card-menu-items button').click(); });
    return document.querySelector('[role="dialog"]');
  }

  test('searches within the selected scope and clears back to the full list', async () => {
    await act(async () => { root.render(<AppsView user={{ uid: 7 }} />); });
    expect(container.querySelector('input[aria-label="搜索应用"]')).toBeNull();
    await act(async () => { container.querySelector('button[aria-label="搜索应用"]').click(); });
    const input = container.querySelector('input[aria-label="搜索应用"]');
    expect(document.activeElement).toBe(input);
    await act(async () => { Simulate.change(input, { target: { value: 'saturday' } }); });
    expect(titles()).toEqual(['Saturday 演示应用']);
    await selectAgent('开发者');
    expect(titles()).toEqual([]);
    expect(container.textContent).toContain('没有找到匹配的应用');
    await act(async () => { container.querySelector('[aria-label="清除应用搜索"]').click(); });
    expect(titles()).toEqual(['好友应用']);
    await act(async () => { Simulate.keyDown(input, { key: 'Escape' }); });
    expect(container.querySelector('input[aria-label="搜索应用"]')).toBeNull();
  });

  test('persists favorites per user and intersects favorites with the Agent filter', async () => {
    await act(async () => { root.render(<AppsView user={{ uid: 7 }} />); });
    await act(async () => { container.querySelector('.cc-app-card-favorite').click(); });
    const favoritesButton = () => [...container.querySelectorAll('.cc-apps-scope button')].find((button) => button.textContent === '收藏');
    await act(async () => { favoritesButton().click(); });
    expect(titles()).toEqual(['好友应用']);
    expect(mocks.requestArtifactLaunch).not.toHaveBeenCalled();
    await selectAgent('中国传统');
    expect(titles()).toEqual([]);
    await selectAgent('全部');
    await act(async () => { root.render(<AppsView key='remounted' user={{ uid: 7 }} />); });
    await act(async () => { favoritesButton().click(); });
    expect(titles()).toEqual(['好友应用']);
    await act(async () => { root.render(<AppsView user={{ uid: 8 }} />); });
    await act(async () => { favoritesButton().click(); });
    expect(titles()).toEqual([]);
    await act(async () => { root.render(<AppsView user={{ uid: 7 }} />); });
    await act(async () => { favoritesButton().click(); });
    expect(titles()).toEqual(['好友应用']);
    await act(async () => { container.querySelector('.cc-app-card-favorite').click(); });
    expect(titles()).toEqual([]);
    expect(JSON.parse(localStorage.getItem('catsco.apps.favorites.7'))).toEqual([]);
  });

  test('copies the gateway public address for sharing, never the conversation-bound viewer URL', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });

    await act(async () => { root.render(<AppsView user={{ uid: 7 }} />); });

    const shareButton = () => container.querySelector('button[aria-label^="复制 Saturday 演示应用"]');
    expect(shareButton()).not.toBeNull();
    await act(async () => { shareButton().click(); });

    // A recipient has no session, so the address must not carry this
    // conversation or the owning bot.
    expect(writeText).toHaveBeenCalledTimes(1);
    const copied = writeText.mock.calls.at(-1)[0];
    expect(copied).toBe('https://artifact.catsco.cc/saturday-demo/');
    expect(copied).not.toContain('artifact-viewer');
    expect(copied).not.toContain('topic');
    expect(copied).not.toContain('agent');

    // The card confirms in place instead of navigating anywhere.
    expect(container.querySelector('button[aria-label^="已复制 Saturday 演示应用"]')).not.toBeNull();
  });

  test('keeps manual copy and retry on the original card without reloading the catalogue', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('clipboard denied'));
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });

    await act(async () => { root.render(<AppsView user={{ uid: 7 }} />); });
    const trigger = container.querySelector('button[aria-label^="复制 Saturday 演示应用"]');
    const card = trigger.closest('article');
    await act(async () => trigger.click());
    const url = card.querySelector('input[readonly]');
    expect(url.value).toBe('https://artifact.catsco.cc/saturday-demo/');
    expect(document.activeElement).toBe(url);
    expect(url.selectionEnd - url.selectionStart).toBe(url.value.length);
    expect(container.querySelector('.cc-apps-state.is-error')).toBeNull();
    expect(container.querySelector('button[aria-label^="已复制"]')).toBeNull();
    writeText.mockResolvedValueOnce(undefined);
    await act(async () => [...card.querySelectorAll('button')].find(b => b.textContent === '重试复制').click());
    expect(writeText.mock.calls).toEqual([[url.value], [url.value]]);
    expect(card.querySelector('input[readonly]')).toBeNull();
    expect(trigger.getAttribute('aria-label')).toContain('已复制');
    expect(document.activeElement).toBe(trigger);
    expect(mocks.getMyBots).toHaveBeenCalledTimes(1);
    expect(mocks.listArtifactApps).toHaveBeenCalledTimes(2);
  });

  test('does not steal focus when the clipboard rejects after leaving a card', async () => {
    let rejectCopy;
    const writeText = vi.fn(() => new Promise((_, reject) => { rejectCopy = reject; }));
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await act(async () => root.render(<AppsView user={{ uid: 7 }} />));
    const trigger = container.querySelector('button[aria-label^="复制 好友应用"]');
    const other = container.querySelector('button[aria-label^="复制 Saturday 演示应用"]');
    await act(async () => { trigger.focus(); trigger.click(); other.focus(); });
    await act(async () => rejectCopy(new Error('denied')));
    expect(document.activeElement).toBe(other);
    expect(container.querySelector('.cc-app-card-share')).toBeNull();
  });

  test('returns focus to share on Escape and ignores a late clipboard rejection after closing', async () => {
    let rejectRetry;
    const writeText = vi.fn().mockRejectedValueOnce(new Error('denied'))
      .mockImplementationOnce(() => new Promise((_, reject) => { rejectRetry = reject; }));
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await act(async () => root.render(<AppsView user={{ uid: 7 }} />));
    const trigger = container.querySelector('button[aria-label^="复制 好友应用"]');
    await act(async () => trigger.click());
    const retry = [...container.querySelectorAll('button')].find(b => b.textContent === '重试复制');
    await act(async () => { retry.focus(); retry.click(); });
    await act(async () => retry.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await act(async () => rejectRetry(new Error('denied')));
    expect(document.activeElement).toBe(trigger);
    expect(container.querySelector('.cc-app-card-share')).toBeNull();
  });

  test('saves shared metadata, uploads an icon and updates the card without launching the app', async () => {
    mocks.uploadFile.mockResolvedValue({ url: '/uploads/icon.png' });
    mocks.updateArtifactApp.mockResolvedValue({ id: 'saturday-demo', title: '订单工作台', description: '共享订单', icon_url: '/uploads/icon.png', can_manage: true });
    const dialog = await openEditor();
    await act(async () => {
      Simulate.change(dialog.querySelector('input:not([type="file"])'), { target: { value: '订单工作台' } });
      Simulate.change(dialog.querySelector('textarea'), { target: { value: '共享订单' } });
    });
    await act(async () => { Simulate.change(dialog.querySelector('input[type="file"]'), { target: { files: [new File(['image'], 'icon.png', { type: 'image/png' })], value: 'icon.png' } }); });
    await act(async () => { Simulate.submit(dialog.querySelector('form')); });
    expect(mocks.updateArtifactApp).toHaveBeenCalledWith('saturday-demo', { title: '订单工作台', description: '共享订单', icon_url: '/uploads/icon.png', visibility: 'public' });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(titles()).toContain('订单工作台');
    expect(container.querySelector('.is-manageable .cc-app-card-avatar img').getAttribute('src')).toBe('/uploads/icon.png');
    expect(mocks.requestArtifactLaunch).not.toHaveBeenCalled();
  });

  test('lets the owner pick who can open the application and stops promising a shared link works', async () => {
    mocks.updateArtifactApp.mockResolvedValue({
      id: 'saturday-demo', title: 'Saturday 演示应用', visibility: 'private', can_manage: true,
    });
    const dialog = await openEditor();
    const select = dialog.querySelector('select');
    // An application published before visibility existed is public, which is how
    // the gateway serves it.
    expect(select.value).toBe('public');
    await act(async () => { Simulate.change(select, { target: { value: 'private' } }); });
    expect(dialog.textContent).toContain('只有你的账号能打开它');
    await act(async () => { Simulate.submit(dialog.querySelector('form')); });
    expect(mocks.updateArtifactApp).toHaveBeenCalledWith('saturday-demo', expect.objectContaining({ visibility: 'private' }));
    // The saved card keeps the new audience, so its share label has to follow.
    expect(container.querySelector('button[aria-label^="复制 Saturday 演示应用"]').getAttribute('title'))
      .toContain('私有应用');
  });

  test('protects edited metadata on backdrop click and asks before discarding it', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    try {
      const dialog = await openEditor();
      const description = dialog.querySelector('textarea');
      await act(async () => { Simulate.change(description, { target: { value: '修改后内容' } }); });
      await act(async () => dialog.parentElement.click());
      expect(dialog.isConnected).toBe(true);
      expect(confirm).not.toHaveBeenCalled();
      await act(async () => {
        description.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(description.value).toBe('修改后内容');
      await act(async () => dialog.querySelector('.cc-app-editor-close').click());
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(dialog.isConnected).toBe(false);
      expect(mocks.updateArtifactApp).not.toHaveBeenCalled();
    } finally {
      confirm.mockRestore();
    }
  });

  test('keeps edits after a failed save and permits retry without optimistic success', async () => {
    mocks.updateArtifactApp.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ title: 'New name', can_manage: true });
    const dialog = await openEditor();
    await act(async () => { Simulate.change(dialog.querySelector('input:not([type="file"])'), { target: { value: 'New name' } }); });
    await act(async () => { Simulate.submit(dialog.querySelector('form')); });
    expect(dialog.querySelector('[role="alert"]').textContent).toContain('修改内容已保留');
    expect(dialog.querySelector('input:not([type="file"])').value).toBe('New name');
    expect(titles()).toContain('Saturday 演示应用');
    await act(async () => { Simulate.submit(dialog.querySelector('form')); });
    expect(titles()).toContain('New name');
  });

  test('says a refused private switch left the application public and saved nothing', async () => {
    const failure = new Error('artifact_visibility_not_applied');
    failure.status = 502;
    failure.data = { error: 'artifact_visibility_not_applied' };
    mocks.updateArtifactApp.mockRejectedValueOnce(failure);
    const dialog = await openEditor();
    await act(async () => { Simulate.change(dialog.querySelector('select'), { target: { value: 'private' } }); });
    await act(async () => { Simulate.submit(dialog.querySelector('form')); });
    const alert = dialog.querySelector('[role="alert"]').textContent;
    expect(alert).toContain('没有生效');
    expect(alert).toContain('仍是公开的');
    expect(alert).toContain('没有保存');
    expect(titles()).toContain('Saturday 演示应用');
  });

  test('Escape closes the editor without saving and returns focus to its menu trigger', async () => {
    await openEditor();
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(mocks.updateArtifactApp).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(container.querySelector('.cc-app-card-menu summary'));
  });

  test('opens an application from the global catalogue independently of any previous conversation', async () => {
    await act(async () => {
      root.render(<AppsView user={{ uid: 7 }} topicId="usr_123" />);
      await Promise.resolve();
    });

    await selectAgent('中国传统文化分析顾问');

    expect(mocks.listArtifactApps).toHaveBeenCalledWith('42', { agentWindow: true, signal: expect.any(AbortSignal) });
    expect(titles()).toEqual(['Saturday 演示应用']);

    await act(async () => {
      container.querySelector('.cc-app-card-button').click();
      await Promise.resolve();
    });

    expect(mocks.requestArtifactLaunch).toHaveBeenCalledWith({
      app: 'saturday-demo',
    });
    expect(container.querySelector('.cc-apps-viewer-frame')?.getAttribute('src'))
      .toBe('https://artifact.catsco.cc/_launch/saturday-demo?code=one-time');
    expect(container.textContent).toContain('返回应用');
    await act(async () => { container.querySelector('[aria-label="返回应用列表"]').click(); });
    expect(titles()).toEqual(['Saturday 演示应用']);
    await selectAgent('全部');
    expect(titles()).toEqual(['好友应用', 'Saturday 演示应用']);
  });

  test('keeps the catalogue visible after a launch failure and retries with an authenticated URL', async () => {
    mocks.requestArtifactLaunch.mockRejectedValueOnce(new Error('artifact_gateway_unavailable'));
    await act(async () => { root.render(<AppsView user={{ uid: 7 }} />); });
    await act(async () => { container.querySelector('[aria-label="打开应用 好友应用"]').click(); });

    expect(container.querySelector('iframe')).toBeNull();
    expect(titles()).toContain('好友应用');
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('暂时无法打开「好友应用」');

    let finishLaunch;
    mocks.requestArtifactLaunch.mockReturnValueOnce(new Promise(resolve => { finishLaunch = resolve; }));
    const retry = container.querySelector('.cc-apps-launch-error button');
    retry.focus();
    await act(async () => { retry.click(); });
    expect(container.querySelector('.cc-apps-launch-error button')).toBe(retry);
    expect(document.activeElement).toBe(retry);
    expect(retry.getAttribute('aria-disabled')).toBe('true');
    expect(retry.textContent).toBe('打开中');
    expect(container.querySelector('.cc-app-card-loading')).toBeNull();
    await act(async () => { retry.click(); });
    expect(mocks.requestArtifactLaunch.mock.calls).toEqual([[{ app: 'friend-demo' }], [{ app: 'friend-demo' }]]);
    await act(async () => { finishLaunch({ launch_url: 'https://artifact.catsco.cc/_launch/friend-demo' }); });
    expect(container.querySelector('iframe').src).toContain('/_launch/');
    expect(container.querySelector('.cc-apps-launch-error')).toBeNull();
  });

  test('keeps the current preview after an external launch fails and still confirms after a retry', async () => {
    const openWindow = vi.spyOn(window, 'open').mockImplementation(() => null);
    try {
      await act(async () => { root.render(<AppsView user={{ uid: 7 }} />); });
      await act(async () => { container.querySelector('[aria-label="打开应用 好友应用"]').click(); });
      const preview = container.querySelector('iframe');

      mocks.requestArtifactLaunch.mockResolvedValueOnce({});
      await act(async () => { container.querySelector('.cc-apps-viewer-external').click(); });
      expect(container.querySelector('iframe')).toBe(preview);
      expect(container.querySelector('[role="alert"]')?.textContent).toContain('暂时无法打开「好友应用」');
      expect(openWindow).not.toHaveBeenCalled();

      await act(async () => { container.querySelector('.cc-apps-launch-error button').click(); });
      const confirmation = document.querySelector('[role="alertdialog"]');
      expect(confirmation?.textContent).toContain('当前页面会保留。');
      expect(openWindow).not.toHaveBeenCalled();
      await act(async () => { Array.from(confirmation.querySelectorAll('button')).find((button) => button.textContent === '仍然打开').click(); });
      expect(openWindow).toHaveBeenCalledWith('https://artifact.catsco.cc/_launch/saturday-demo?code=one-time', '_blank', 'noopener,noreferrer');
    } finally {
      openWindow.mockRestore();
    }
  });

  test('keeps available apps when one Agent fails, and retries the failed list', async () => {
    const original = mocks.listArtifactApps.getMockImplementation();
    mocks.listArtifactApps.mockImplementation(async (uid) => {
      if (uid === '43') throw new Error('offline');
      return original(uid);
    });
    await act(async () => { root.render(<AppsView user={{ uid: 7 }} />); });
    expect(titles()).toEqual(['Saturday 演示应用']);
    expect(container.querySelector('[role="alert"]').textContent).toContain('列表可能不完整');
    await selectAgent('开发者');
    expect(titles()).toEqual([]);
    expect(container.querySelector('[role="alert"]').textContent).toContain('这个 Agent');
    mocks.listArtifactApps.mockImplementation(original);
    await act(async () => { container.querySelector('[role="alert"] button').click(); });
    expect(titles()).toEqual(['好友应用']);
    expect(mocks.listArtifactApps.mock.calls.filter(([uid]) => uid === '42')).toHaveLength(1);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  test('migrates legacy favorites and opens an alias-only app by ID after reversing owner catalogue order', async () => {
    localStorage.setItem('catsco.apps.favorites.7', JSON.stringify([JSON.stringify(['42', 'user-app'])]));
    mocks.getMyBots.mockResolvedValue({ bots: [{ uid: 42, relation: 'owner' }, { uid: 44, relation: 'owner' }] });
    const release = {};
    mocks.listArtifactApps.mockImplementation(uid => new Promise(resolve => {
      release[uid] = () => resolve({ apps: [{ id: 'user-app', title: '海报', agent: '7', urls: ['https://artifact.catsco.cc/user-app/'] }] });
    }));
    await act(async () => root.render(<AppsView user={{ uid: 7 }} />));
    await act(async () => { release['42'](); release['44'](); });
    await act(async () => container.querySelector('.cc-apps-refresh').click());
    await act(async () => { release['44'](); release['42'](); });
    expect(titles()).toEqual(['海报']);
    expect(container.textContent).toContain('我创建的');
    expect(container.querySelector('.cc-app-card-favorite').getAttribute('aria-pressed')).toBe('true');
    await act(async () => container.querySelector('.cc-app-card-button').click());
    expect(mocks.requestArtifactLaunch).toHaveBeenCalledWith({ app: 'user-app' });
  });

  test('keeps a second catalogue request alive while saving an edit', async () => {
    const original = mocks.listArtifactApps.getMockImplementation();
    let finish;
    mocks.listArtifactApps.mockImplementation(uid => uid === '43' ? new Promise(resolve => { finish = resolve; }) : original(uid));
    mocks.updateArtifactApp.mockResolvedValue({ title: '新名字' });
    const dialog = await openEditor();
    await act(async () => Simulate.submit(dialog.querySelector('form')));
    await act(async () => finish(await original('43')));
    expect(titles()).toEqual(expect.arrayContaining(['新名字', '好友应用']));
  });

  test.each([false, true])('returns focus to the original window trigger on Esc after retry=%s', async retry => {
    if (retry) mocks.requestArtifactLaunch.mockRejectedValueOnce(new Error('offline'));
    await act(async () => root.render(<AppsView user={{ uid: 7 }} />));
    const trigger = container.querySelector('[aria-label="在新页面打开 Saturday 演示应用"]');
    await act(async () => { trigger.focus(); trigger.click(); });
    if (retry) await act(async () => container.querySelector('.cc-apps-launch-error button').click());
    expect(document.querySelector('[role="alertdialog"]')).toBeTruthy();
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(document.activeElement).toBe(trigger);
  });

  test('silently skips a legacy-only Agent when its new catalog is unavailable', async () => {
    const original = mocks.listArtifactApps.getMockImplementation();
    mocks.listArtifactApps.mockImplementation(async (uid) => {
      if (uid === '43') {
        const error = new Error('not found');
        error.status = 404;
        throw error;
      }
      return original(uid);
    });
    await act(async () => { root.render(<AppsView user={{ uid: 7 }} />); });
    expect(titles()).toEqual(['Saturday 演示应用']);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  test('removes stale cards when an Agent now reports that it only has the legacy catalogue', async () => {
    await act(async () => { root.render(<AppsView user={{ uid: 7 }} />); });
    const original = mocks.listArtifactApps.getMockImplementation();
    mocks.listArtifactApps.mockImplementation(async (uid) => {
      if (uid === '43') throw Object.assign(new Error('not found'), { status: 404 });
      return { apps: [] };
    });
    await act(async () => { container.querySelector('.cc-apps-refresh').click(); });
    expect(titles()).toEqual([]);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    mocks.listArtifactApps.mockImplementation(original);
  });

  test('does not claim to show remaining apps when every Agent request fails', async () => {
    mocks.listArtifactApps.mockRejectedValue(new Error('backend unavailable'));
    await act(async () => { root.render(<AppsView user={{ uid: 7 }} />); });
    expect(titles()).toEqual([]);
    expect(container.querySelector('[role="alert"]').textContent).toContain('共享应用暂时无法加载');
    expect(container.textContent).not.toContain('已展示其余应用');
  });

  test('handles empty lists and missing timestamps while keeping dated apps first', async () => {
    mocks.listArtifactApps.mockImplementation(async (uid) => ({ apps: uid === '43' ? [] : [
      { id: 'undated', title: '无日期', url: 'https://artifact.catsco.cc/undated/' },
      { id: 'created', title: '新建应用', url: 'https://artifact.catsco.cc/created/', created_at: '2026-09-20T00:00:00Z' },
    ] }));
    await act(async () => { root.render(<AppsView user={{ uid: 7 }} />); });
    expect(titles()).toEqual(['新建应用', '无日期']);
    await selectAgent('开发者');
    expect(container.textContent).toContain('这个 Agent 还没有共享应用');
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  test('ignores a previous user request that completes after switching accounts', async () => {
    let resolveOld;
    mocks.getMyBots.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }));
    await act(async () => { root.render(<AppsView user={{ uid: 7 }} />); });
    mocks.getMyBots.mockResolvedValue({ bots: [] });
    mocks.listArtifactApps.mockResolvedValue({ apps: [] });
    await act(async () => { root.render(<AppsView user={{ uid: 8 }} />); });
    await act(async () => { resolveOld({ bots: [{ uid: 42, relation: 'owner' }] }); });
    expect(titles()).toEqual([]);
    expect(mocks.listArtifactApps.mock.calls.map(([id]) => id)).toEqual(['8']);
  });

  test('keeps the latest app selection when an older launch finishes later', async () => {
    const finish = {};
    mocks.requestArtifactLaunch.mockImplementation(({ app }) => new Promise((resolve) => { finish[app] = resolve; }));
    await act(async () => { root.render(<AppsView user={{ uid: 7 }} />); });
    await act(async () => { container.querySelector('[aria-label="打开应用 Saturday 演示应用"]').click(); });
    await act(async () => { container.querySelector('[aria-label="打开应用 好友应用"]').click(); });
    await act(async () => { finish['friend-demo']({ launch_url: 'https://artifact.catsco.cc/friend-demo/?code=new' }); });
    expect(container.querySelector('iframe').title).toBe('好友应用');
    expect(container.querySelector('iframe').getAttribute('sandbox').split(' ')).toContain('allow-downloads');
    await act(async () => { finish['saturday-demo']({ launch_url: 'https://artifact.catsco.cc/saturday-demo/?code=old' }); });
    expect(container.querySelector('iframe').title).toBe('好友应用');
  });

  test('cancels pending launches when returning to the list or leaving the page', async () => {
    const openWindow = vi.spyOn(window, 'open').mockImplementation(() => null);
    try {
      await act(async () => { root.render(<AppsView user={{ uid: 7 }} />); });
      await act(async () => { container.querySelector('[aria-label="打开应用 好友应用"]').click(); });
      let finish;
      mocks.requestArtifactLaunch.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
      await act(async () => { container.querySelector('.cc-apps-viewer-external').click(); });
      await act(async () => { container.querySelector('[aria-label="返回应用列表"]').click(); });
      await act(async () => { finish({ launch_url: 'https://artifact.catsco.cc/friend-demo/?code=late' }); });
      expect(openWindow).not.toHaveBeenCalled();
      expect(container.querySelector('iframe')).toBeNull();
      await act(async () => { container.querySelector('[aria-label="在新页面打开 好友应用"]').click(); });
      await act(async () => { root.render(null); });
      await act(async () => { finish({ launch_url: 'https://artifact.catsco.cc/friend-demo/?code=unmounted' }); });
      expect(openWindow).not.toHaveBeenCalled();
    } finally {
      openWindow.mockRestore();
    }
  });

  test('starts new searches and filters at the top, without resetting scroll on refresh', async () => {
    const viewStateRef = { current: null };
    await act(async () => root.render(<AppsView user={{ uid: 7 }} viewStateRef={viewStateRef} />));
    const list = container.querySelector('.cc-apps-page');
    const scroll = () => { list.scrollTop = 900; Simulate.scroll(list); };
    await act(async () => scroll());
    await act(async () => container.querySelector('.cc-apps-refresh').click());
    expect(list.scrollTop).toBe(900);
    await act(async () => container.querySelector('button[aria-label="搜索应用"]').click());
    await act(async () => Simulate.change(container.querySelector('[aria-label="搜索应用"]'), { target: { value: '应用' } }));
    expect(list.scrollTop).toBe(0);
    await act(async () => scroll());
    await selectAgent('开发者');
    expect(list.scrollTop).toBe(0);
    expect(viewStateRef.current.scrollTop).toBe(0);
  });

  test('restores cached cards, filters and the list scroll while refreshing in the background', async () => {
    const viewStateRef = { current: null };
    await act(async () => { root.render(<AppsView user={{ uid: 7 }} viewStateRef={viewStateRef} />); });
    await selectAgent('中国传统');
    await act(async () => { [...container.querySelectorAll('.cc-apps-scope button')].find((button) => button.textContent === '我可管理').click(); });
    await act(async () => { container.querySelector('button[aria-label="搜索应用"]').click(); });
    await act(async () => { Simulate.change(container.querySelector('[aria-label="搜索应用"]'), { target: { value: 'Saturday' } }); });
    const list = container.querySelector('[aria-label="共享应用"]');
    list.scrollTop = 360;
    await act(async () => { Simulate.scroll(list); });
    await act(async () => { root.render(null); });
    let rejectRefresh;
    mocks.getMyBots.mockImplementationOnce(() => new Promise((_, reject) => { rejectRefresh = reject; }));
    await act(async () => { root.render(<AppsView user={{ uid: 7 }} viewStateRef={viewStateRef} />); });
    expect(titles()).toEqual(['Saturday 演示应用']);
    expect(container.querySelector('[aria-label="搜索应用"]').value).toBe('Saturday');
    expect(container.querySelector('[aria-label="选择 Agent"]').textContent).toBe('中国传统文化分析顾问');
    expect(container.querySelector('.cc-apps-scope [aria-pressed="true"]').textContent).toBe('我可管理');
    expect(container.querySelector('[aria-label="共享应用"]').scrollTop).toBe(360);
    expect(container.querySelector('[data-loading-kind="apps"]')).toBeNull();
    expect(container.querySelector('[aria-label="共享应用"]').getAttribute('aria-busy')).toBe('true');
    await act(async () => { rejectRefresh(new Error('offline')); });
    expect(titles()).toEqual(['Saturday 演示应用']);
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
  });

  test('returns to the same favorite list without caching viewer credentials or dialogs', async () => {
    const viewStateRef = { current: null };
    await act(async () => { root.render(<AppsView user={{ uid: 7 }} viewStateRef={viewStateRef} />); });
    await act(async () => { container.querySelector('[aria-label="收藏 好友应用"]').click(); });
    await act(async () => { [...container.querySelectorAll('.cc-apps-scope button')].find((button) => button.textContent === '收藏').click(); });
    container.querySelector('[aria-label="共享应用"]').scrollTop = 240;
    await act(async () => { container.querySelector('[aria-label="打开应用 好友应用"]').click(); });
    expect(container.querySelector('iframe')).not.toBeNull();
    expect(JSON.stringify(viewStateRef.current)).not.toContain('one-time');
    expect(viewStateRef.current).not.toHaveProperty('selectedApp');
    expect(viewStateRef.current).not.toHaveProperty('editingApp');
    await act(async () => { container.querySelector('[aria-label="返回应用列表"]').click(); });
    expect(container.querySelector('[aria-label="共享应用"]').scrollTop).toBe(240);
    await act(async () => { root.render(null); });
    mocks.getMyBots.mockImplementationOnce(() => new Promise(() => {}));
    await act(async () => { root.render(<AppsView user={{ uid: 7 }} viewStateRef={viewStateRef} />); });
    expect(container.querySelector('iframe')).toBeNull();
    expect(titles()).toEqual(['好友应用']);
    expect(container.querySelector('.cc-apps-scope [aria-pressed="true"]').textContent).toBe('收藏');
    expect(container.querySelector('[aria-label="共享应用"]').scrollTop).toBe(240);
  });

  test('never restores another account cache or a launch pending for that account', async () => {
    const viewStateRef = { current: null };
    await act(async () => { root.render(<AppsView user={{ uid: 7 }} viewStateRef={viewStateRef} />); });
    await act(async () => { container.querySelector('button[aria-label="搜索应用"]').click(); });
    await act(async () => { Simulate.change(container.querySelector('[aria-label="搜索应用"]'), { target: { value: 'Saturday' } }); });
    let finishLaunch;
    mocks.requestArtifactLaunch.mockImplementationOnce(() => new Promise((resolve) => { finishLaunch = resolve; }));
    await act(async () => { container.querySelector('.cc-app-card-button').click(); });
    mocks.getMyBots.mockImplementationOnce(() => new Promise(() => {}));
    await act(async () => { root.render(<AppsView user={{ uid: 8 }} viewStateRef={viewStateRef} />); });
    expect(titles()).toEqual([]);
    expect(container.querySelector('[aria-label="搜索应用"]').value).toBe('');
    expect(viewStateRef.current.uid).toBe('8');
    await act(async () => { finishLaunch({ launch_url: 'https://artifact.catsco.cc/saturday-demo/?code=old-user' }); });
    expect(container.querySelector('iframe')).toBeNull();
  });

  test('retains previously loaded Agent cards on transient refresh failures but removes revoked access', async () => {
    await act(async () => { root.render(<AppsView user={{ uid: 7 }} />); });
    mocks.listArtifactApps.mockImplementation(async (uid) => {
      if (uid === '43') throw new Error('offline');
      return { apps: [] };
    });
    await act(async () => { container.querySelector('.cc-apps-refresh').click(); });
    expect(titles()).toEqual(['好友应用']);
    expect(container.querySelector('[role="alert"]').textContent).toContain('列表可能不完整');
    mocks.listArtifactApps.mockRejectedValue(Object.assign(new Error('no access'), { status: 403 }));
    await act(async () => { container.querySelector('.cc-apps-refresh').click(); });
    expect(titles()).toEqual([]);
  });

  test.each([401, 403])('clears cached catalogue data when the Agent roster rejects access (%s)', async (status) => {
    const viewStateRef = { current: null };
    await act(async () => { root.render(<AppsView user={{ uid: 7 }} viewStateRef={viewStateRef} />); });
    expect(titles()).toHaveLength(2);
    await selectAgent('开发者');
    mocks.getMyBots.mockRejectedValueOnce(Object.assign(new Error('no access'), { status }));
    await act(async () => { container.querySelector('.cc-apps-refresh').click(); });
    expect(titles()).toEqual([]);
    expect(container.querySelector('[aria-label="选择 Agent"]').textContent).toBe('全部 Agent');
    expect(viewStateRef.current.apps).toEqual([]);
    expect(viewStateRef.current.agents).toEqual([]);
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    await act(async () => { root.render(null); });
    mocks.getMyBots.mockImplementationOnce(() => new Promise(() => {}));
    await act(async () => { root.render(<AppsView user={{ uid: 7 }} viewStateRef={viewStateRef} />); });
    expect(titles()).toEqual([]);
  });

  test('reopens the active Artifact across an F5 page reload without storing one-time launch credentials', async () => {
    const openWindow = vi.spyOn(window, 'open').mockImplementation(() => null);
    try {
      window.history.replaceState({ ccView: { uid: 7, view: 'apps' } }, '', '/');
      await act(async () => { root.render(<AppsView user={{ uid: 7 }} />); });
      await act(async () => { container.querySelector('[aria-label="打开应用 好友应用"]').click(); });

      expect(container.querySelector('iframe')?.src)
        .toBe('https://artifact.catsco.cc/_launch/saturday-demo?code=one-time');
      expect(window.history.state.ccView).toEqual({ uid: 7, view: 'apps', app: 'friend-demo' });
      expect(JSON.stringify(window.history.state)).not.toContain('one-time');

      // Simulate an F5 reload: fresh component tree, empty in-memory cache, preserved history.state.
      await act(async () => { root.unmount(); });
      root = createRoot(container);
      mocks.requestArtifactLaunch.mockResolvedValueOnce({
        launch_url: 'https://artifact.catsco.cc/_launch/friend-demo?code=reloaded-code',
      });
      await act(async () => { root.render(<AppsView user={{ uid: 7 }} />); });

      expect(mocks.requestArtifactLaunch).toHaveBeenLastCalledWith({ app: 'friend-demo' });
      expect(container.querySelector('iframe')?.src)
        .toBe('https://artifact.catsco.cc/_launch/friend-demo?code=reloaded-code');
      expect(container.querySelector('.cc-apps-viewer-title')?.textContent).toBe('好友应用');
      expect(container.querySelector('[aria-label="刷新应用"]')).not.toBeNull();

      mocks.requestArtifactLaunch.mockResolvedValueOnce({
        launch_url: 'https://artifact.catsco.cc/_launch/friend-demo?code=window-code',
      });
      await act(async () => { container.querySelector('.cc-apps-viewer-external').click(); });
      const confirmation = document.querySelector('[role="alertdialog"]');
      await act(async () => {
        [...confirmation.querySelectorAll('button')].find(node => node.textContent === '仍然打开').click();
      });
      expect(openWindow).toHaveBeenCalledWith(
        'https://artifact.catsco.cc/_launch/friend-demo?code=window-code',
        '_blank',
        'noopener,noreferrer',
      );

      await act(async () => { container.querySelector('[aria-label="返回应用列表"]').click(); });
      expect(titles()).toEqual(['好友应用', 'Saturday 演示应用']);
      expect(window.history.state.ccView).toEqual({ uid: 7, view: 'apps' });

      // Reloading again from the catalogue stays on the catalogue.
      await act(async () => { root.unmount(); });
      root = createRoot(container);
      await act(async () => { root.render(<AppsView user={{ uid: 7 }} />); });
      expect(container.querySelector('iframe')).toBeNull();
      expect(titles()).toEqual(['好友应用', 'Saturday 演示应用']);
    } finally {
      openWindow.mockRestore();
    }
  });

  test('navigates between the catalogue and open Artifacts on browser Back/Forward and isolates accounts', async () => {
    window.history.replaceState({ ccView: { uid: 7, view: 'apps' } }, '', '/');
    const viewStateRef = { current: null };
    await act(async () => { root.render(<AppsView user={{ uid: 7 }} viewStateRef={viewStateRef} />); });
    const list = container.querySelector('[aria-label="共享应用"]');
    list.scrollTop = 320;
    await act(async () => { Simulate.scroll(list); });

    await act(async () => { container.querySelector('[aria-label="打开应用 好友应用"]').click(); });
    expect(container.querySelector('iframe')).not.toBeNull();

    // Browser Back returns to the catalogue and restores scroll position.
    window.history.replaceState({ ccView: { uid: 7, view: 'apps' } }, '', '/');
    await act(async () => { window.dispatchEvent(new PopStateEvent('popstate')); });
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.querySelector('[aria-label="共享应用"]').scrollTop).toBe(320);

    // Browser Forward mints a fresh launch credential instead of reusing a spent code.
    // Any slow launch started from the catalogue before Forward must be cancelled.
    let finishSlowLaunch;
    mocks.requestArtifactLaunch.mockImplementationOnce(() => new Promise(resolve => { finishSlowLaunch = resolve; }));
    await act(async () => { container.querySelector('[aria-label="打开应用 Saturday 演示应用"]').click(); });

    mocks.requestArtifactLaunch.mockResolvedValueOnce({
      launch_url: 'https://artifact.catsco.cc/_launch/friend-demo?code=forward-code',
    });
    window.history.replaceState({ ccView: { uid: 7, view: 'apps', app: 'friend-demo' } }, '', '/');
    await act(async () => { window.dispatchEvent(new PopStateEvent('popstate')); });
    expect(container.querySelector('iframe')?.src)
      .toBe('https://artifact.catsco.cc/_launch/friend-demo?code=forward-code');

    await act(async () => {
      finishSlowLaunch({ launch_url: 'https://artifact.catsco.cc/_launch/saturday-demo?code=stale-slow' });
    });
    expect(container.querySelector('iframe')?.src)
      .toBe('https://artifact.catsco.cc/_launch/friend-demo?code=forward-code');
    expect(window.history.state.ccView.app).toBe('friend-demo');

    // Another account must never inherit user 7's open Artifact from history.state.
    await act(async () => { root.render(<AppsView user={{ uid: 8 }} viewStateRef={viewStateRef} />); });
    expect(container.querySelector('iframe')).toBeNull();
  });
});
