import { getStorage } from './storage-access';

function groupIdFromTopicId(topicId) {
  const match = String(topicId || '').match(/^grp_(\d+)$/);
  if (!match) return undefined;
  const groupId = Number(match[1]);
  return Number.isFinite(groupId) && groupId > 0 ? groupId : undefined;
}

export function normalizeActiveTopic(value) {
  if (!value) return null;

  if (typeof value === 'string') {
    if (!value || value === '[object Object]') return null;
    const groupId = groupIdFromTopicId(value);
    return {
      topicId: value,
      name: '',
      isGroup: Boolean(groupId),
      groupId,
    };
  }

  if (typeof value === 'object' && value.topicId) {
    const explicitGroupId = Number(value.groupId);
    const groupId = Number.isFinite(explicitGroupId) && explicitGroupId > 0
      ? explicitGroupId
      : groupIdFromTopicId(value.topicId);
    const normalized = {
      topicId: value.topicId,
      name: value.name || '',
      isGroup: Boolean(value.isGroup || groupId),
      groupId,
      avatar_url: value.avatar_url || '',
      friendId: value.friendId,
    };
    if (Object.prototype.hasOwnProperty.call(value, 'isBot')) normalized.isBot = Boolean(value.isBot);
    if (Object.prototype.hasOwnProperty.call(value, 'hasBot')) normalized.hasBot = Boolean(value.hasBot);
    if (Object.prototype.hasOwnProperty.call(value, 'isAgentTask')) normalized.isAgentTask = Boolean(value.isAgentTask);
    if (Object.prototype.hasOwnProperty.call(value, 'memberCount')) normalized.memberCount = Number(value.memberCount || 0);
    return normalized;
  }

  return null;
}

export function lastTopicStorageKey(uid) {
  return uid ? `v3_last_topic:${uid}` : 'v3_last_topic';
}

export function readStoredTopic(uid, storage = getStorage()) {
  if (!storage) return null;
  try {
    // The legacy key has no owner. It may describe a different account's chat.
    const raw = storage.getItem(lastTopicStorageKey(uid));
    if (!raw) return null;
    try {
      return normalizeActiveTopic(JSON.parse(raw));
    } catch {
      return normalizeActiveTopic(raw);
    }
  } catch {
    return null;
  }
}

export function writeStoredTopic(uid, topic, storage = getStorage()) {
  if (!storage) return;
  try {
    const key = lastTopicStorageKey(uid);
    const normalized = normalizeActiveTopic(topic);
    if (!normalized) {
      storage.removeItem(key);
      return;
    }

    const serialized = JSON.stringify(normalized);
    storage.setItem(key, serialized);
  } catch {
    // Stored topics are a convenience and must not interrupt the workspace.
  }
}

export function shouldForgetStoredTopic(error) {
  return error?.status === 400 || error?.status === 403 || error?.status === 404;
}
