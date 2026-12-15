import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { clearAccountSessions, forgetAccount, openWithoutSavedAccounts, otherAccounts, prepareAccountSwitch, savedAccountToken } from './account-sessions';
import { readStoredUserProfile, writeStoredUserProfile } from './user-profile';
import { ARTIFACT_PREVIEW_LEASE_STORAGE_KEY } from '../artifact-preview-coordinator';

const login = uid => ({
  uid, username: 'user-' + uid, display_name: '同名用户', email: uid + '@example.test',
  token: 'header.' + btoa(JSON.stringify({ userId: uid })) + '.session',
});
const a = login(11);
const b = login(22);
const c = login(33);

async function loadPage(url = '/') {
  window.history.replaceState(null, '', url);
  vi.resetModules();
  return import('../auth-session');
}

function stage(from, target) {
  return prepareAccountSwitch(from, from.token, target);
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  sessionStorage.setItem('oc_token', a.token);
  localStorage.setItem('oc_token', a.token);
  writeStoredUserProfile(a);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  clearAccountSessions();
  window.history.replaceState(null, '', '/');
});

test('switches only in the destination document and keeps secondary credentials out of browser defaults', async () => {
  const old = await loadPage();
  sessionStorage.setItem(ARTIFACT_PREVIEW_LEASE_STORAGE_KEY, 'previous-preview');
  sessionStorage.setItem('catsco_commercial_payment_request_ids_v1', 'previous-order');
  const pending = stage(a, { ...b, password: 'not-to-be-stored' });
  expect(pending.url).toMatch(/^\/\?switch_account=[a-f\d-]+$/);
  expect(JSON.stringify(sessionStorage)).not.toContain('not-to-be-stored');
  expect(old.getToken()).toBe(a.token);
  expect(readStoredUserProfile().uid).toBe(a.uid);
  const current = await loadPage(pending.url);
  expect(location.search).toBe('');
  expect(current.getToken()).toBe(b.token);
  expect(readStoredUserProfile().uid).toBe(b.uid);
  expect(sessionStorage.getItem(ARTIFACT_PREVIEW_LEASE_STORAGE_KEY)).toBeNull();
  expect(sessionStorage.getItem('catsco_commercial_payment_request_ids_v1')).toBeNull();
  expect(localStorage.getItem('oc_token')).toBe(b.token);
  expect(JSON.stringify(localStorage)).not.toContain(a.token);
  expect(savedAccountToken(b.uid, a.uid)).toBe(a.token);
  expect(savedAccountToken(c.uid, a.uid)).toBeUndefined();
  expect(otherAccounts(b.uid)).toEqual([expect.objectContaining({ uid: a.uid })]);
  expect(otherAccounts(b.uid)[0]).not.toHaveProperty('token');
  expect(JSON.stringify(sessionStorage)).not.toContain(a.email);
  expect((await loadPage()).getToken()).toBe(b.token);
});

test('supports several accounts, most recent first, without duplicates and with explicit removal', async () => {
  await loadPage(stage(a, b).url);
  await loadPage(stage(b, c).url);
  expect(otherAccounts(c.uid).map(row => row.uid)).toEqual([b.uid, a.uid]);
  const current = await loadPage(stage(c, a).url);
  expect(otherAccounts(a.uid).map(row => row.uid)).toEqual([c.uid, b.uid]);
  forgetAccount(a.uid, c.uid);
  expect(otherAccounts(a.uid).map(row => row.uid)).toEqual([b.uid]);
  expect(JSON.stringify(sessionStorage)).not.toContain(c.token);
  expect(current.getToken()).toBe(a.token);
  current.setToken(null);
  expect(otherAccounts(a.uid)).toEqual([]);
  expect(JSON.stringify(sessionStorage)).not.toContain(b.token);
});

test('rejects same account, untrusted profile, expired login and a stale or cancelled handoff', async () => {
  expect(() => stage(a, a)).toThrow(/已在使用/);
  const cancelled = stage(a, b);
  cancelled.cancel();
  expect((await loadPage(cancelled.url)).getToken()).toBe(a.token);
  expect((await loadPage(stage(a, { ...b, token: c.token }).url)).getToken()).toBe(a.token);
  const expired = { ...b, token: 'header.' + btoa(JSON.stringify({ userId: 22, exp: 1 })) + '.old' };
  expect((await loadPage(stage(a, expired).url)).getToken()).toBe(a.token);
  const stale = stage(a, b);
  const newer = stage(a, c);
  stale.cancel();
  expect((await loadPage(newer.url)).getToken()).toBe(c.token);
  expect((await loadPage(stale.url)).getToken()).toBe(c.token);
  expect(readStoredUserProfile().uid).toBe(c.uid);
});

test('an abandoned handoff expires even when the old login is still active', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const pending = stage(a, b);
  vi.advanceTimersByTime(61000);
  expect((await loadPage(pending.url)).getToken()).toBe(a.token);
  expect(readStoredUserProfile().uid).toBe(a.uid);
});

test('does not activate an interrupted switch after logout or a later sign-in', async () => {
  const session = await loadPage();
  const pending = stage(a, b);
  session.setToken(null);
  writeStoredUserProfile(c);
  session.setToken(c.token);
  expect((await loadPage(pending.url)).getToken()).toBe(c.token);
  expect(JSON.stringify(sessionStorage)).not.toContain(b.token);
});

test.each(['oc_token', 'oc_user', 'cc.tabAccounts.v1'])('keeps profile and token together if writing %s fails', async key => {
  const pending = stage(a, b);
  const write = sessionStorage.setItem.bind(sessionStorage);
  vi.spyOn(sessionStorage, 'setItem').mockImplementation((k, value) => {
    if (k === key) throw new Error('Quota exceeded');
    write(k, value);
  });
  expect((await loadPage(pending.url)).getToken()).toBe(a.token);
  expect(sessionStorage.getItem('oc_token')).toBe(a.token);
  expect(localStorage.getItem('oc_token')).toBe(a.token);
  expect(readStoredUserProfile().uid).toBe(a.uid);
  expect(otherAccounts(a.uid)).toEqual([]);
});

test('a normal reload discards an interrupted switch and the previous link cannot reactivate it', async () => {
  const pending = stage(a, b);
  expect((await loadPage('/?task=42')).getToken()).toBe(a.token);
  expect(location.search).toBe('?task=42');
  expect(sessionStorage.getItem('cc.switchAccount.v1')).toBeNull();
  expect((await loadPage(pending.url)).getToken()).toBe(a.token);
});

test.each([a.token, c.token])('a full browser store clears only the old login default on switch', async previous => {
  localStorage.setItem('oc_token', previous);
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('Quota exceeded'); });
  const session = await loadPage(stage(a, b).url);
  expect(session.getToken()).toBe(b.token);
  session.setToken(null);
  expect(localStorage.getItem('oc_token')).toBe(previous === a.token ? null : previous);
});

test('child previews keep the active identity but cannot reuse secondary sessions or a pending switch', async () => {
  await loadPage(stage(a, b).url);
  stage(b, c);
  const copy = new Map(['oc_token', 'cc.tabAccounts.v1', 'cc.switchAccount.v1'].map(k => [k, sessionStorage.getItem(k)]));
  const child = { opener: window, sessionStorage: { removeItem: key => copy.delete(key) } };
  vi.spyOn(window, 'open').mockReturnValueOnce(child).mockReturnValueOnce(null);
  expect(openWithoutSavedAccounts('/artifact-viewer')).toBe(child);
  expect(child.opener).toBeNull();
  expect([...copy]).toEqual([['oc_token', b.token]]);
  expect(savedAccountToken(b.uid, a.uid)).toBe(a.token);
  expect(sessionStorage.getItem('cc.switchAccount.v1')).toBeTruthy();
  expect(openWithoutSavedAccounts('/artifact-viewer')).toBeNull();
});

test('refuses to switch if session storage is blocked', () => {
  vi.spyOn(sessionStorage, 'setItem').mockImplementation(() => { throw new Error('denied'); });
  expect(() => stage(a, b)).toThrow(/存储空间/);
  expect(readStoredUserProfile().uid).toBe(a.uid);
});
