import { readStorageValue, removeStorageValue, writeStorageValue } from './storage-access';
import { normalizeUserProfile, readStoredUserProfile, writeStoredUserProfile } from './user-profile';
import { ARTIFACT_PREVIEW_LEASE_STORAGE_KEY } from '../artifact-preview-coordinator';

const ACCOUNTS = 'cc.tabAccounts.v1';
const PENDING = 'cc.switchAccount.v1';
const TAB = 'sessionStorage';
const storageError = '无法保存登录状态，请检查浏览器存储空间后重试。';
let switchError = '';

export function takeSwitchError() {
  const error = switchError;
  switchError = '';
  return error;
}

function readJSON(key) {
  try {
    return JSON.parse(readStorageValue(key, TAB));
  } catch {
    return null;
  }
}

function accountLabel({ uid, username, display_name, avatar_url }) {
  return { uid, username, display_name, avatar_url };
}

// Only inactive accounts live here. Keep them in this tab, never in the
// browser-wide login default. A normal sign-in starts with an empty list.
function entriesFor(uid) {
  const data = readJSON(ACCOUNTS);
  if (!uid || data?.owner !== String(uid) || !Array.isArray(data.entries)) return [];
  return data.entries.filter(row => row?.uid && String(row.uid) !== String(uid)
    && typeof row.token === 'string' && row.token);
}

function saveEntries(uid, entries) {
  return entries.length
    ? writeStorageValue(ACCOUNTS, JSON.stringify({ owner: String(uid), entries }), TAB)
    : removeStorageValue(ACCOUNTS, TAB);
}

export function otherAccounts(uid) {
  return entriesFor(uid).map(accountLabel);
}

export function savedAccountToken(uid, targetUid) {
  return entriesFor(uid).find(row => String(row.uid) === String(targetUid))?.token;
}

export function forgetAccount(uid, targetUid) {
  const remaining = entriesFor(uid).filter(row => String(row.uid) !== String(targetUid));
  if (!saveEntries(uid, remaining)) throw new Error(storageError);
}

export function clearAccountSessions(storage = TAB) {
  removeStorageValue(ACCOUNTS, storage);
  removeStorageValue(PENDING, storage);
}

// A popup that needs a WindowProxy (handoff, blocked-popup detection) cannot
// use the noopener feature. Its initial blank document already has a copy of
// sessionStorage. Strip the extra accounts before the destination loads.
export function openWithoutSavedAccounts(url) {
  const child = window.open(url, '_blank');
  if (!child || child === window) return child;
  try {
    child.opener = null;
    const storage = child.sessionStorage;
    if (storage && storage !== window.sessionStorage) clearAccountSessions(storage);
  } catch {
    // Storage may be disabled or the browser may already isolate the popup.
  }
  return child;
}

// Navigation can be cancelled by a dirty editor's beforeunload prompt. Never
// give the outgoing document the new token, even briefly. The URL carries
// only a single-use nonce, no account identifier, password or session data.
export function prepareAccountSwitch(current, currentToken, target) {
  const profile = normalizeUserProfile(target);
  if (!profile?.uid || !target.token) throw new Error('无法读取账号资料，请重新登录。');
  if (String(profile.uid) === String(current.uid)) throw new Error('你已在使用这个账号。');
  if (!currentToken || readStorageValue('oc_token', TAB) !== currentToken
    || String(readStoredUserProfile()?.uid) !== String(current.uid)) throw new Error(storageError);

  const nonce = Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16)).join('-');
  const record = { nonce, from: String(current.uid), profile, token: target.token, time: Date.now() };
  if (!writeStorageValue(PENDING, JSON.stringify(record), TAB)) throw new Error(storageError);
  return {
    url: '/?switch_account=' + nonce,
    cancel() {
      if (readJSON(PENDING)?.nonce === nonce) removeStorageValue(PENDING, TAB);
    },
  };
}

export function consumeAccountSwitch(currentToken, validToken) {
  const nonce = new URLSearchParams(window.location.search).get('switch_account');
  if (!nonce || window.location.pathname !== '/') {
    // A reload while preparing the previous page must discard its handoff.
    removeStorageValue(PENDING, TAB);
    return null;
  }
  window.history.replaceState(null, '', '/');
  const pending = readJSON(PENDING);
  removeStorageValue(PENDING, TAB);
  const current = readStoredUserProfile();
  if (pending?.nonce !== nonce) return null;
  switchError = '切换未完成，已保留原账号，请重试。';
  if (!current?.uid || String(current.uid) !== pending.from
    || !Number.isFinite(pending.time) || Date.now() - pending.time >= 60_000 || !pending.profile?.uid
    || !validToken(pending.token, pending.profile.uid) || !validToken(currentToken, current.uid)) return null;

  const { profile, token } = pending;
  const previous = entriesFor(current.uid);
  const entries = [
    { ...accountLabel(current), token: currentToken },
    ...previous.filter(row => String(row.uid) !== String(profile.uid)),
  ];
  if (!saveEntries(profile.uid, entries)) return null;
  // On quota errors restore the old profile and list. The active tab token is
  // the last required write, so the workspace never boots with mismatched data.
  if (!writeStoredUserProfile(profile) || !writeStorageValue('oc_token', token, TAB)) {
    saveEntries(current.uid, previous);
    writeStoredUserProfile(current);
    return null;
  }
  removeStorageValue(ARTIFACT_PREVIEW_LEASE_STORAGE_KEY, TAB);
  removeStorageValue('catsco_commercial_payment_request_ids_v1', TAB);
  if (!writeStorageValue('oc_token', token) && readStorageValue('oc_token') === currentToken) {
    // Quota exhaustion must not leave the old account as a default for new tabs.
    removeStorageValue('oc_token');
  }
  switchError = '';
  return token;
}
