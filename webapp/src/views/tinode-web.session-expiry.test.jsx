import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  allowNavigation: false,
  token: 'session-token',
  sessionRevision: 1,
  wsMessage: null,
  connectWS: vi.fn(),
  getRelayAdminAccess: vi.fn(),
  disconnectWS: vi.fn(),
  getMe: vi.fn(),
  setToken: vi.fn(),
}));

vi.mock('../api', () => {
  const api = {
    getRelayAdminAccess: mocks.getRelayAdminAccess,
    getServiceAgentsCatalogAccess: vi.fn().mockResolvedValue({ allowed: false }),
    relayAdminProxyURL: (path) => `/api/admin/relay${path}`,
    getRelayUsage: vi.fn().mockResolvedValue({ summary: null }),
    getRelayConfig: vi.fn().mockResolvedValue({}),
    getMe: mocks.getMe,
    getWikiMemoryAvailability: vi.fn().mockResolvedValue({ enabled: false }),
    getAgents: vi.fn().mockResolvedValue({ agents: [] }),
    getDevices: vi.fn().mockResolvedValue({ devices: [] }),
    getAgentQuota: vi.fn().mockResolvedValue({}),
    getGroupInfo: vi.fn().mockResolvedValue({}),
    unsubscribePush: vi.fn().mockResolvedValue({}),
  };
  return {
    api,
    setToken: mocks.setToken,
    getToken: () => mocks.token,
    getAuthRevision: () => mocks.sessionRevision,
    isCurrentAuthSession: (token, revision) => Boolean(token)
      && token === mocks.token && revision === mocks.sessionRevision,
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
  useFeedback: () => ({ confirm: vi.fn() }),
}));

vi.mock('../components/auth-flow-background', () => ({ default: () => null }));
vi.mock('./agent-entry-bind-view', () => ({ default: () => <div data-testid="agent-entry" /> }));
vi.mock('../widgets/creation-review', () => ({
  Catalogue: ({ children }) => children({ works: [], ready: false, refresh: vi.fn() }),
  PublishButton: () => null,
}));
vi.mock('./skillhub-view', () => ({
  default: function Market({ user, qingjian, onRegisterNavigation }) {
    React.useEffect(() => onRegisterNavigation?.(action => {
      if (mocks.allowNavigation) action();
    }), [onRegisterNavigation]);
    return <div data-testid="market" data-owner={user.uid} data-qingjian={qingjian}/>;
  },
}));
vi.mock('./sidepanel-view', () => ({ default: () => null }));
vi.mock('../utils/push-operation', () => ({ enqueuePushOperation: vi.fn(() => Promise.resolve()) }));
vi.mock('../utils/push-tab-coordination', () => ({ pushTabCoordinator: {} }));
vi.mock('../utils/push-session-cleanup', () => ({ cleanupPushForSession: vi.fn() }));
vi.mock('../utils/theme-access', () => ({
  THEME_STORAGE_KEY: 'theme',
  isLiquidTheme: () => false,
  isLiquidThemeUnlocked: () => false,
  normalizeTheme: (theme) => theme === 'tide' ? 'tide' : 'light',
  saveLiquidThemeUnlock: () => true,
  applyDocumentTheme: vi.fn(),
  verifyLiquidThemePassword: vi.fn(),
}));

import TinodeWeb, { resetComposerDraftStore } from './tinode-web';
import { COMPOSER_DRAFT_STORAGE_PREFIX } from '../utils/composer-draft-storage';

let container;
let root;

beforeEach(() => {
  mocks.token = 'session-token';
  mocks.allowNavigation = false;
  mocks.sessionRevision = 1;
  mocks.wsMessage = null;
  mocks.getRelayAdminAccess.mockReset().mockResolvedValue({ allowed: false });
  mocks.getMe.mockResolvedValue({ uid: 1, username: 'cats' });
  mocks.getMe.mockClear();
  mocks.connectWS.mockImplementation((onMessage) => {
    mocks.wsMessage = onMessage;
    return true;
  });
  mocks.connectWS.mockClear();
  mocks.disconnectWS.mockClear();
  mocks.setToken.mockImplementation((nextToken) => {
    mocks.token = nextToken;
  });
  mocks.setToken.mockClear();
  sessionStorage.clear();
  sessionStorage.setItem('oc_user', JSON.stringify({ uid: 1, username: 'cats' }));
  window.history.replaceState(null, '', '/e/invite-1?source=email#accept');
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  container.remove();
  sessionStorage.clear();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});

test('returns from login to the gallery skill market and honors its navigation guard', async () => {
  window.history.replaceState(null, '', '/login?next=%2Fqingjian%2Fskills');
  await act(async () => { root.render(<TinodeWeb location={{ pathname: '/login', search: window.location.search }} />); });
  expect(window.location.pathname).toBe('/qingjian/skills');
  await act(async () => { root.render(<TinodeWeb location={{ pathname: window.location.pathname }} />); });
  await act(async () => { await vi.dynamicImportSettled(); });
  const market = container.querySelector('[data-testid="market"]');
  expect(market).toBeTruthy();
  expect(container.querySelector('#qj-skills-tab').getAttribute('aria-pressed')).toBe('true');
  expect(container.querySelector('.tc-logo svg.tide-cat')).toBeTruthy();
  expect(market.dataset.owner).toBe('1');
  expect(market.dataset.qingjian).toBe('true');
  const back = container.querySelector('button[aria-label="返回展厅"]');
  await act(async () => { back.click(); });
  expect(window.location.pathname).toBe('/qingjian/skills');
  mocks.allowNavigation = true;
  await act(async () => { back.click(); });
  expect(window.location.pathname).toBe('/qingjian/gallery');
});

test('replaces draft maps so stale callbacks cannot restore a closed session draft', () => {
  const staleStore = {
    inputDrafts: new Map([['p2p_1_2', 'old session draft']]),
    structuredMentionDrafts: new Map(),
    attachmentDrafts: new Map(),
  };
  const draftStoreRef = { current: staleStore };

  const activeStore = resetComposerDraftStore(draftStoreRef);
  staleStore.inputDrafts.set('p2p_1_2', 'late-send draft');
  staleStore.structuredMentionDrafts.set('p2p_1_2', [{ target: 'usr2' }]);
  staleStore.attachmentDrafts.set('p2p_1_2', [{ name: 'late-upload.png' }]);

  expect(draftStoreRef.current).toBe(activeStore);
  expect(activeStore).not.toBe(staleStore);
  expect(activeStore.inputDrafts.get('p2p_1_2')).toBeUndefined();
  expect(activeStore.structuredMentionDrafts.get('p2p_1_2')).toBeUndefined();
  expect(activeStore.attachmentDrafts.get('p2p_1_2')).toBeUndefined();
});

test('keeps the current deep link when a WebSocket session expires', async () => {
  const staleDraftKey = `${COMPOSER_DRAFT_STORAGE_PREFIX}99`;
  sessionStorage.setItem(staleDraftKey, JSON.stringify({
    inputDrafts: [['p2p_99_1', 'stale draft']],
  }));

  await act(async () => {
    root.render(<TinodeWeb />);
  });

  await vi.waitFor(() => expect(mocks.wsMessage).toEqual(expect.any(Function)));

  await act(async () => {
    mocks.wsMessage({ _type: 'ws_auth_expired' });
  });

  await vi.waitFor(() => {
    expect(`${window.location.pathname}${window.location.search}${window.location.hash}`)
      .toBe('/login?next=%2Fe%2Finvite-1%3Fsource%3Demail%23accept');
  });
  expect(sessionStorage.getItem(staleDraftKey)).toBeNull();
});

test('recovers a valid session when its cached profile is missing', async () => {
  sessionStorage.removeItem('oc_user');

  await act(async () => {
    root.render(<TinodeWeb location={{ pathname: '/e/invite-1', search: '', hash: '' }} />);
  });

  await vi.waitFor(() => {
    expect(container.querySelector('[data-testid="agent-entry"]')).toBeTruthy();
  });
  expect(mocks.getMe).toHaveBeenCalledTimes(1);
  expect(JSON.parse(sessionStorage.getItem('oc_user'))).toMatchObject({ uid: 1, username: 'cats' });
  expect(mocks.setToken).not.toHaveBeenCalled();
});

test('recovers a valid session when caching the recovered profile fails', async () => {
  sessionStorage.removeItem('oc_user');
  const originalSetItem = Storage.prototype.setItem;
  const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function setItem(key, value) {
    if (key === 'oc_user') throw new DOMException('Storage quota exceeded', 'QuotaExceededError');
    return originalSetItem.call(this, key, value);
  });

  try {
    await act(async () => {
      root.render(<TinodeWeb location={{ pathname: '/e/invite-1', search: '', hash: '' }} />);
    });

    await vi.waitFor(() => {
      expect(container.querySelector('[data-testid="agent-entry"]')).toBeTruthy();
    });
    expect(mocks.getMe).toHaveBeenCalled();
  } finally {
    setItemSpy.mockRestore();
  }
});

test('keeps a deep link stable while a missing cached profile is recovered', async () => {
  sessionStorage.removeItem('oc_user');
  let resolveProfile;
  mocks.getMe.mockImplementation(() => new Promise((resolve) => {
    resolveProfile = resolve;
  }));

  await act(async () => {
    root.render(<TinodeWeb />);
  });

  await vi.waitFor(() => expect(mocks.getMe).toHaveBeenCalledTimes(1));
  expect(`${window.location.pathname}${window.location.search}${window.location.hash}`)
    .toBe('/e/invite-1?source=email#accept');

  await act(async () => {
    resolveProfile({ uid: 1, username: 'cats' });
  });

  await vi.waitFor(() => {
    expect(container.querySelector('[data-testid="agent-entry"]')).toBeTruthy();
  });
  expect(`${window.location.pathname}${window.location.search}${window.location.hash}`)
    .toBe('/e/invite-1?source=email#accept');
});

test('bounds a stalled restore, preserves drafts and ignores a late rejection after retry', async () => {
  vi.useFakeTimers();
  sessionStorage.removeItem('oc_user');
  const draftKey = `${COMPOSER_DRAFT_STORAGE_PREFIX}1`;
  const draft = JSON.stringify({ inputDrafts: [['p2p_1_2', 'unsent draft']] });
  sessionStorage.setItem(draftKey, draft);
  let rejectFirst;
  mocks.getMe.mockImplementationOnce(() => new Promise((_, reject) => { rejectFirst = reject; }));
  await act(async () => { root.render(<TinodeWeb />); });
  const { signal } = mocks.getMe.mock.calls[0][0];
  expect(container.textContent).toContain('正在恢复登录状态');
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(signal.aborted).toBe(true);
  expect(container.querySelector('[role="alert"]').textContent).toContain('连接超时');
  expect(sessionStorage.getItem(draftKey)).toBe(draft);
  expect(mocks.setToken).not.toHaveBeenCalled();

  await act(async () => { container.querySelector('.cc-workspace-loading-retry').click(); });
  expect(container.querySelector('[data-testid="agent-entry"]')).toBeTruthy();
  await act(async () => { rejectFirst(Object.assign(new Error('late rejection'), { status: 401 })); });
  expect(mocks.getMe).toHaveBeenCalledTimes(2);
  expect(mocks.setToken).not.toHaveBeenCalled();
  expect(JSON.parse(sessionStorage.getItem('oc_user')).uid).toBe(1);
  expect(window.location.href).toContain('/e/invite-1?source=email#accept');
});

test('restores on reconnect after a service error and stops listening after success', async () => {
  sessionStorage.removeItem('oc_user');
  mocks.getMe.mockRejectedValueOnce(Object.assign(new Error('internal detail'), { status: 503 }));
  await act(async () => { root.render(<TinodeWeb />); });
  expect(container.querySelector('[role="alert"]').textContent).toContain('服务暂时不可用');
  expect(container.textContent).not.toContain('internal detail');
  await act(async () => { window.dispatchEvent(new Event('online')); });
  expect(container.querySelector('[data-testid="agent-entry"]')).toBeTruthy();
  await act(async () => { window.dispatchEvent(new Event('online')); });
  expect(mocks.getMe).toHaveBeenCalledTimes(2);
  expect(mocks.setToken).not.toHaveBeenCalled();
});

test('restarts recovery after a session revision change even if the token is unchanged', async () => {
  sessionStorage.removeItem('oc_user');
  let resolveFirst;
  mocks.getMe.mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }));
  await act(async () => { root.render(<TinodeWeb />); });
  const { signal } = mocks.getMe.mock.calls[0][0];
  mocks.sessionRevision += 1;
  await act(async () => { root.render(<TinodeWeb />); });
  expect(signal.aborted).toBe(true);
  await act(async () => { resolveFirst({ uid: 2, username: 'old' }); });
  expect(mocks.getMe).toHaveBeenCalledTimes(2);
  expect(JSON.parse(sessionStorage.getItem('oc_user')).uid).toBe(1);
  expect(container.querySelector('[data-testid="agent-entry"]')).toBeTruthy();
});

test('clears a missing-profile session only after the server rejects its token', async () => {
  sessionStorage.removeItem('oc_user');
  const unauthorized = Object.assign(new Error('登录状态已失效'), { status: 401 });
  mocks.getMe.mockRejectedValue(unauthorized);

  await act(async () => {
    root.render(<TinodeWeb location={{ pathname: '/e/invite-1', search: '', hash: '' }} />);
  });

  await vi.waitFor(() => {
    expect(mocks.setToken).toHaveBeenCalledWith(null);
  });
});

test('clears a missing-profile session when the account no longer exists', async () => {
  sessionStorage.removeItem('oc_user');
  const missingUser = Object.assign(new Error('用户不存在'), { status: 404 });
  mocks.getMe.mockRejectedValue(missingUser);

  await act(async () => {
    root.render(<TinodeWeb location={{ pathname: '/e/invite-1', search: '', hash: '' }} />);
  });

  await vi.waitFor(() => {
    expect(mocks.setToken).toHaveBeenCalledWith(null);
  });
});

test.each(['allowed', 'denied', 'failed'])('gates the Tide home usage panel on %s Relay access', async (result) => {
  localStorage.setItem('theme', 'tide');
  localStorage.setItem('catsco_tide_scene', 'quiet');
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  mocks.getRelayAdminAccess.mockImplementation(async () => {
    await pending;
    if (result === 'failed') throw new Error('offline');
    return { allowed: result === 'allowed' };
  });
  const button = () => container.querySelector('.tide-controls button[aria-label="模型用量"]');
  const panel = () => container.querySelector('iframe[title="模型用量管理"]');
  await act(async () => {
    root.render(<TinodeWeb location={{ pathname: '/', search: '', hash: '' }} />);
    await import('../widgets/tide-entry');
  });
  await vi.waitFor(() => expect(container.querySelector('.tide-controls')).toBeTruthy());
  expect(button()).toBeNull();
  await act(async () => finish());
  expect(panel()).toBeNull();
  if (result !== 'allowed') {
    expect(button()).toBeNull();
    return;
  }
  await act(async () => container.querySelector('[aria-label="天气场景"]').click());
  expect(container.querySelector('.tide-picker')).toBeTruthy();
  await act(async () => {
    button().click();
    await import('./relay-admin-panel');
  });
  expect(container.querySelector('.tide-picker')).toBeNull();
  await vi.waitFor(() => expect(panel()?.getAttribute('src')).toBe('/api/admin/relay/local/usage-admin'));
  await act(async () => container.querySelector('button[aria-label="关闭模型用量管理"]').click());
  expect(panel()).toBeNull();
  expect(mocks.getRelayAdminAccess).toHaveBeenCalledTimes(1);
});

test('waits for Relay access, switches reports, and preserves manual opening after dismissal', async () => {
  let allowRelayAccess;
  mocks.getRelayAdminAccess.mockImplementation(() => new Promise((resolve) => {
    allowRelayAccess = resolve;
  }));
  const dates = 'from_day=2026-11-29&to_day=2026-12-01';
  const overview = `?relay_report=1&beta_view=overview&${dates}&channel=api%2Bweb&metric=credits&kind=ignored&next=ignored`;
  const orders = `?relay_report=1&beta_view=orders&${dates}&kind=charge&channel=ignored&metric=ignored`;
  const render = (search) => act(async () => {
    root.render(<TinodeWeb location={{ pathname: '/', search, hash: '' }} />);
  });
  const iframe = () => container.querySelector('iframe[title="模型用量管理"]');
  const manualButton = () => container.querySelector('button[aria-label="模型用量"]');

  await render(overview);
  expect(mocks.getRelayAdminAccess).toHaveBeenCalledTimes(1);
  expect(iframe()).toBeNull();
  expect(manualButton()).toBeNull();

  await act(async () => {
    allowRelayAccess({ allowed: true });
    await import('./relay-admin-panel');
  });
  await vi.waitFor(() => expect(iframe()?.getAttribute('src')).toBe(
    `/api/admin/relay/local/pricing-analytics?beta_view=overview&${dates}&channel=api%2Bweb&metric=credits`,
  ));

  await render(orders);
  const ordersSrc = `/api/admin/relay/local/pricing-analytics?beta_view=orders&${dates}&kind=charge`;
  expect(iframe()?.getAttribute('src')).toBe(ordersSrc);
  await act(async () => container.querySelector('button[aria-label="重新载入模型用量管理"]').click());
  expect(iframe()?.getAttribute('src')).toBe(ordersSrc);

  await act(async () => container.querySelector('button[aria-label="关闭模型用量管理"]').click());
  await render(`${orders}&unrelated=changed`);
  expect(iframe()).toBeNull();
  await act(async () => manualButton().click());
  expect(iframe()?.getAttribute('src')).toBe('/api/admin/relay/local/usage-admin');
  expect(mocks.getRelayAdminAccess).toHaveBeenCalledTimes(1);
});

test.each([false, new Error('access request failed')])('leaves Relay hidden when access returns %s', async (result) => {
  if (result instanceof Error) mocks.getRelayAdminAccess.mockRejectedValue(result);
  await act(async () => {
    root.render(<TinodeWeb location={{ pathname: '/', search: '?relay_report=1&beta_view=orders' }} />);
  });
  expect(mocks.getRelayAdminAccess).toHaveBeenCalledTimes(1);
  expect(container.querySelector('iframe[title="模型用量管理"]')).toBeNull();
  expect(container.querySelector('button[aria-label="模型用量"]')).toBeNull();
});

test.each([
  ['/', '?beta_view=orders'],
  ['/', '?relay_report=1&beta_view=other'],
  ['/settings', '?relay_report=1&beta_view=orders'],
])('does not auto-open Relay for %s%s', async (pathname, search) => {
  mocks.getRelayAdminAccess.mockResolvedValue({ allowed: true });
  await act(async () => root.render(<TinodeWeb location={{ pathname, search }} />));
  expect(container.querySelector('button[aria-label="模型用量"]')).toBeTruthy();
  expect(container.querySelector('iframe[title="模型用量管理"]')).toBeNull();
});
