import { getStorage } from './storage-access';

export const USER_PROFILE_STORAGE_KEY = 'oc_user';

export function normalizeUserProfile(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const uid = raw.uid ?? raw.id;
  if (uid === undefined || uid === null || uid === '') return null;
  const username = raw.username || '';
  const profile = {
    uid,
    username,
    email: raw.email || '',
    display_name: raw.display_name || username,
    avatar_url: raw.avatar_url || '',
    account_type: raw.account_type || 'human',
    created_at: typeof raw.created_at === 'string' ? raw.created_at : '',
  };
  if (raw.artifact_v2_enabled === true) {
    profile.artifact_v2_enabled = true;
  }
  return profile;
}

export function readStoredUserProfile(storage) {
  try {
    const source = storage ?? getStorage('sessionStorage');
    const serialized = source?.getItem(USER_PROFILE_STORAGE_KEY);
    return serialized ? normalizeUserProfile(JSON.parse(serialized)) : null;
  } catch {
    return null;
  }
}

export function writeStoredUserProfile(raw, storage) {
  const profile = normalizeUserProfile(raw);
  if (!profile) return null;

  try {
    const source = storage ?? getStorage('sessionStorage');
    source?.setItem(USER_PROFILE_STORAGE_KEY, JSON.stringify(profile));
    return profile;
  } catch {
    return null;
  }
}

export function clearStoredUserProfile(storage) {
  try {
    const source = storage ?? getStorage('sessionStorage');
    source?.removeItem(USER_PROFILE_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}
