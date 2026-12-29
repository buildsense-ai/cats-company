import { readStorageValue } from './storage-access';

export const taskTrashKey = uid => 'qingjian.trash.v1.' + uid;
export function hiddenHistoryStorageKey(uid) {
  return `cc_hidden_history_v1:${uid || 'guest'}`;
}

export function loadHiddenHistoryIds(uid) {
  try {
    const raw = readStorageValue(hiddenHistoryStorageKey(uid));
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.map((value) => String(value || '').trim()).filter(Boolean));
  } catch (error) {
    console.warn('Failed to restore hidden history:', error);
    return new Set();
  }
}

export function loadRemovedTasks(uid) {
  try {
    const ids = JSON.parse(readStorageValue(taskTrashKey(uid)) || '[]');
    if (Array.isArray(ids)) return new Set(ids.map(String));
  } catch { /* Ignore invalid local history. */ }
  return new Set();
}

export function excludedTasks(uid) {
  const ids = loadRemovedTasks(uid);
  for (const id of loadHiddenHistoryIds(uid)) {
    if (!id.startsWith('grp_')) ids.add(id);
  }
  return [...ids];
}
