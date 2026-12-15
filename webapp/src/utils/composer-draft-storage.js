import {
  getStorage,
  readStorageValue,
  removeStorageValue,
  storageKeys,
  writeStorageValue,
} from './storage-access';
import { clearPersistedGatewayAnnotationDrafts } from './gateway-annotation-drafts';

export const COMPOSER_DRAFT_STORAGE_PREFIX = 'catsco_composer_drafts:v1:';
export const COMPOSER_QUEUE_STORAGE_PREFIX = 'cc.composerQueue.v1.';
export const COMPOSER_RECOVERY_STORAGE_PREFIX = 'cc.composerRecovery.v1.';
export const NEW_TASK_DRAFT_KEY = 'new-task';

export function firstSendStorageKey(uid, draftKey = NEW_TASK_DRAFT_KEY) {
  return uid ? `${COMPOSER_DRAFT_STORAGE_PREFIX}first:${uid}:${draftKey}` : '';
}

// Async upload callbacks can outlive the composer that created them. Keep a
// process-local revision per store/key so a sent or explicitly replaced draft
// can invalidate callbacks without putting transient state in sessionStorage.
const draftRevisionStores = new WeakMap();
const draftMutationStores = new WeakMap();
const draftStoreRegistries = new Map();
const objectDraftStoreRegistries = new WeakMap();

// A SkillHub handoff may mount the workspace in a new document. Keep the
// session copy for the current tab and mirror it to localStorage so the next
// document can hydrate the same user-scoped draft.
function storageTargets(storage) {
  if (storage && typeof storage === 'object') return [storage];
  const storageType = String(storage || 'sessionStorage');
  return storageType === 'sessionStorage'
    ? ['sessionStorage', 'localStorage']
    : [storageType];
}

function normalizeDraftKey(key) {
  return String(key || '');
}

function registryFor(storage) {
  if (storage && typeof storage === 'object') {
    let registry = objectDraftStoreRegistries.get(storage);
    if (!registry) {
      registry = new Map();
      objectDraftStoreRegistries.set(storage, registry);
    }
    return registry;
  }

  const storageType = String(storage || 'sessionStorage');
  let registry = draftStoreRegistries.get(storageType);
  if (!registry) {
    registry = new Map();
    draftStoreRegistries.set(storageType, registry);
  }
  return registry;
}

function mutationStoreFor(store) {
  return store?.getDraftMutationStore?.() || store;
}

function revisionStoreFor(store) {
  return store?.getDraftRevisionStore?.() || store;
}

function isPhoneUploadSession(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && typeof value.session_id === 'string' && value.session_id.length > 0;
}

function normalizePhoneUploadSession(value) {
  if (!isPhoneUploadSession(value)) return null;
  const ignored = Array.isArray(value.ignored_file_keys)
    ? [...new Set(value.ignored_file_keys.map(String).filter(Boolean))]
    : [];
  return ignored.length ? { ...value, ignored_file_keys: ignored } : { ...value };
}

function normalizeTaskContext(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const agent = value.agent && typeof value.agent === 'object' && !Array.isArray(value.agent)
    ? { ...value.agent }
    : null;
  const candidateProjectId = Number(value.projectId);
  const projectId = Number.isFinite(candidateProjectId) && candidateProjectId > 0
    ? candidateProjectId
    : 0;
  const deviceId = typeof value.deviceId === 'string' ? value.deviceId.trim() : '';
  if (!agent && projectId === 0 && !deviceId) return null;
  return {
    agent,
    projectId,
    projectName: projectId > 0 ? String(value.projectName || '') : '',
    ...(deviceId && { deviceId }),
  };
}

function revisionMapFor(store) {
  if (!store || (typeof store !== 'object' && typeof store !== 'function')) return null;
  let revisions = draftRevisionStores.get(store);
  if (!revisions) {
    revisions = new Map();
    draftRevisionStores.set(store, revisions);
  }
  return revisions;
}

function mutationMapFor(store) {
  if (!store || (typeof store !== 'object' && typeof store !== 'function')) return null;
  let mutations = draftMutationStores.get(store);
  if (!mutations) {
    mutations = new Map();
    draftMutationStores.set(store, mutations);
  }
  return mutations;
}

function draftEntries(entries, acceptsValue) {
  if (!Array.isArray(entries)) return [];
  return entries.flatMap((entry) => {
    if (!Array.isArray(entry) || entry.length !== 2) return [];
    const [key, value] = entry;
    return typeof key === 'string' && key && acceptsValue(value) ? [[key, value]] : [];
  });
}

function readDraftSnapshot(storageKey, storage) {
  if (!storageKey) return null;
  try {
    const serialized = readStorageValue(storageKey, storage);
    if (!serialized) return null;
    const stored = JSON.parse(serialized);
    return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : null;
  } catch {
    return null;
  }
}

const fields = ['inputDrafts', 'replyDrafts', 'structuredMentionDrafts', 'attachmentDrafts',
  'phoneUploadSessions', 'taskContextDrafts'];

// Keep all parts of a message together. Two tabs must never combine one's
// text with the other's attachments, quote or mentions.
function byTopic(snapshot) {
  const topics = new Map();
  for (const field of fields) {
    for (const [key, value] of draftEntries(snapshot?.[field], () => true)) {
      if (!topics.has(key)) topics.set(key, {});
      topics.get(key)[field] = value;
    }
  }
  return topics;
}

function asSnapshot(topics) {
  const result = {};
  for (const [key, record] of topics) {
    for (const field of fields) {
      if (record[field] != null) (result[field] ||= []).push([key, record[field]]);
    }
  }
  return result;
}

function readDraftSnapshots(storageKey, storage) {
  if (!storageKey) return {};
  const tab = readDraftSnapshot(storageKey, storage);
  if (storage !== 'sessionStorage') return tab || {};
  const shared = readDraftSnapshot(storageKey, 'localStorage');
  const topics = byTopic(shared);
  const prefix = storageKey + ':topic:';
  for (const key of storageKeys()) {
    if (!key.startsWith(prefix)) continue;
    const record = readDraftSnapshot(key, 'localStorage');
    if (record) topics.set(key.slice(prefix.length), record);
  }
  // A private edit takes precedence in the tab that wrote it, even if a
  // different tab has since saved a conflicting edit to the same topic.
  const own = new Set(Array.isArray(tab?.editedTopics) ? tab.editedTopics : []);
  for (const [key, record] of byTopic(tab)) {
    if (own.has(key) || (!tab?.editedTopics && (!topics.has(key) || tab.updatedAt >= (shared?.updatedAt || 0)))) {
      topics.set(key, record);
      own.add(key);
    }
  }
  return { ...asSnapshot(topics), editedTopics: [...own] };
}

export function composerDraftStorageKey(userID) {
  const normalizedUserID = String(userID || '').trim();
  return normalizedUserID ? `${COMPOSER_DRAFT_STORAGE_PREFIX}${normalizedUserID}` : '';
}

export function clearPersistedComposerDrafts(storage = 'sessionStorage') {
  const targets = storageTargets(storage);
  const targetObjects = targets.map((target) => getStorage(target)).filter(Boolean);
  if (targetObjects.length === 0) return 0;
  const registries = new Set(targets.map((target) => registryFor(target)));

  const keys = new Set();
  const tab = getStorage('sessionStorage');
  let queueRemoved = 0;
  targetObjects.forEach((target) => {
    for (const key of storageKeys(target)) {
      if (key.startsWith(COMPOSER_DRAFT_STORAGE_PREFIX)) {
        keys.add(key);
      } else if (target === tab && (key.startsWith(COMPOSER_QUEUE_STORAGE_PREFIX)
        || key.startsWith(COMPOSER_RECOVERY_STORAGE_PREFIX))) {
        // Switched-out accounts have no live queue to clear. A later sign-in
        // could otherwise resume sending from this tab's persisted queue.
        if (removeStorageValue(key, target)) queueRemoved += 1;
      }
    }
  });

  // Close every known account store, including stores that have not written a
  // snapshot yet. This prevents a late callback from recreating a draft after
  // logout has cleared the storage keys.
  new Set([...registries].flatMap((registry) => [...registry.values()]))
    .forEach((store) => store.close?.());
  registries.forEach((registry) => registry.clear());

  // Gateway annotation drafts share the same logout lifecycle as composer
  // drafts (they must never outlive the login that wrote them), so the
  // combined cleanup also sweeps their prefix. The dedicated function stays
  // exported for callers that only target annotation drafts.
  let gatewayRemoved = 0;
  targetObjects.forEach((target) => {
    gatewayRemoved += clearPersistedGatewayAnnotationDrafts(target);
  });

  return [...keys].reduce((removed, key) => {
    let removedFromStorage = false;
    targetObjects.forEach((target) => {
      if (removeStorageValue(key, target)) removedFromStorage = true;
    });
    return removedFromStorage ? removed + 1 : removed;
  }, 0) + gatewayRemoved + queueRemoved;
}

export function createComposerDraftStore(userID, storage = 'sessionStorage') {
  const storageKey = composerDraftStorageKey(userID);
  const registry = storageKey ? registryFor(storage) : null;
  const previousStore = registry?.get(storageKey);
  const snapshot = readDraftSnapshots(storageKey, storage);
  const editedTopics = new Set(snapshot.editedTopics || []);
  let previousTopics = byTopic(snapshot);
  const inputDrafts = new Map(draftEntries(
    snapshot.inputDrafts,
    (value) => typeof value === 'string' && value,
  ));
  const structuredMentionDrafts = new Map(draftEntries(
    snapshot.structuredMentionDrafts,
    (value) => Array.isArray(value) && value.length > 0,
  ));
  const replyDrafts = new Map(draftEntries(snapshot.replyDrafts, value =>
    Number(value?.id) > 0 && Number(value?.anchorId) > 0 && typeof value?.excerpt === 'string'));
  const attachmentDrafts = new Map(draftEntries(
    snapshot.attachmentDrafts,
    (value) => Array.isArray(value) && value.length > 0,
  ));
  const phoneUploadSessions = new Map(draftEntries(
    snapshot.phoneUploadSessions,
    normalizePhoneUploadSession,
  ).map(([key, value]) => [key, { ...value }]));
  const taskContextDrafts = new Map(draftEntries(
    snapshot.taskContextDrafts,
    normalizeTaskContext,
  ));
  let active = true;
  let closed = false;
  let handoffTarget = null;
  const listeners = new Set();

  const close = () => {
    active = false;
    closed = true;
    handoffTarget = null;
    inputDrafts.clear();
    structuredMentionDrafts.clear();
    replyDrafts.clear();
    attachmentDrafts.clear();
    phoneUploadSessions.clear();
    taskContextDrafts.clear();
    if (registry?.get(storageKey) === draftStore) registry.delete(storageKey);
  };

  const notify = (key) => {
    const change = { key };
    listeners.forEach((listener) => {
      try {
        listener(change);
      } catch {
        // A subscriber must not prevent another draft writer from completing.
      }
    });
  };

  const draftStore = {
    // Maps remain exposed for read-only compatibility with older consumers.
    inputDrafts,
    structuredMentionDrafts,
    getReplyDraft(key) {
      if (handoffTarget) return handoffTarget.getReplyDraft(key);
      return replyDrafts.get(normalizeDraftKey(key)) || null;
    },
    setReplyDraft(key, value) {
      if (handoffTarget) return handoffTarget.setReplyDraft(key, value);
      const normalizedKey = normalizeDraftKey(key);
      if (!normalizedKey || closed) return;
      if (value) replyDrafts.set(normalizedKey, value);
      else replyDrafts.delete(normalizedKey);
      notify(normalizedKey);
    },
    attachmentDrafts,
    phoneUploadSessions,
    taskContextDrafts,
    getInputDraft(key) {
      if (handoffTarget) return handoffTarget.getInputDraft(key);
      const value = inputDrafts.get(normalizeDraftKey(key));
      return typeof value === 'string' ? value : '';
    },
    setInputDraft(key, value) {
      if (handoffTarget) {
        handoffTarget.setInputDraft(key, value);
        return;
      }
      const normalizedKey = normalizeDraftKey(key);
      if (!normalizedKey || closed) return;
      if (typeof value === 'string' && value) inputDrafts.set(normalizedKey, value);
      else inputDrafts.delete(normalizedKey);
      notify(normalizedKey);
    },
    getStructuredMentionDraft(key) {
      if (handoffTarget) return handoffTarget.getStructuredMentionDraft(key);
      const value = structuredMentionDrafts.get(normalizeDraftKey(key));
      return Array.isArray(value) ? [...value] : [];
    },
    setStructuredMentionDraft(key, value) {
      if (handoffTarget) {
        handoffTarget.setStructuredMentionDraft(key, value);
        return;
      }
      const normalizedKey = normalizeDraftKey(key);
      if (!normalizedKey || closed) return;
      if (Array.isArray(value) && value.length > 0) {
        structuredMentionDrafts.set(normalizedKey, [...value]);
      } else {
        structuredMentionDrafts.delete(normalizedKey);
      }
      notify(normalizedKey);
    },
    getAttachmentDraft(key) {
      if (handoffTarget) return handoffTarget.getAttachmentDraft(key);
      const value = attachmentDrafts.get(normalizeDraftKey(key));
      return Array.isArray(value) ? [...value] : [];
    },
    setAttachmentDraft(key, value) {
      if (handoffTarget) {
        handoffTarget.setAttachmentDraft(key, value);
        return;
      }
      const normalizedKey = normalizeDraftKey(key);
      if (!normalizedKey || closed) return;
      if (Array.isArray(value) && value.length > 0) {
        attachmentDrafts.set(normalizedKey, [...value]);
      } else {
        attachmentDrafts.delete(normalizedKey);
      }
      notify(normalizedKey);
    },
    getPhoneUploadSession(key) {
      if (handoffTarget) return handoffTarget.getPhoneUploadSession(key);
      const value = phoneUploadSessions.get(normalizeDraftKey(key));
      return normalizePhoneUploadSession(value);
    },
    setPhoneUploadSession(key, value) {
      if (handoffTarget) {
        handoffTarget.setPhoneUploadSession(key, value);
        return;
      }
      const normalizedKey = normalizeDraftKey(key);
      if (!normalizedKey || closed) return;
      const normalizedValue = normalizePhoneUploadSession(value);
      if (normalizedValue) phoneUploadSessions.set(normalizedKey, normalizedValue);
      else phoneUploadSessions.delete(normalizedKey);
      notify(normalizedKey);
    },
    getTaskContextDraft(key) {
      if (handoffTarget) return handoffTarget.getTaskContextDraft(key);
      return normalizeTaskContext(taskContextDrafts.get(normalizeDraftKey(key)));
    },
    setTaskContextDraft(key, value) {
      if (handoffTarget) {
        handoffTarget.setTaskContextDraft(key, value);
        return;
      }
      const normalizedKey = normalizeDraftKey(key);
      if (!normalizedKey || closed) return;
      const normalizedValue = normalizeTaskContext(value);
      if (normalizedValue) taskContextDrafts.set(normalizedKey, normalizedValue);
      else taskContextDrafts.delete(normalizedKey);
      notify(normalizedKey);
    },
    persist() {
      if (handoffTarget) {
        handoffTarget.persist();
        return;
      }
      // A composer can finish an upload after its workspace has unmounted.
      // Keep inactive stores writable until logout closes them so a replacement
      // store can hydrate the late result from either persisted storage copy.
      if (closed || !storageKey) return;
      try {
        const next = {
          inputDrafts: [...inputDrafts],
          ...(replyDrafts.size ? { replyDrafts: [...replyDrafts] } : {}),
          structuredMentionDrafts: [...structuredMentionDrafts],
          attachmentDrafts: [...attachmentDrafts],
          phoneUploadSessions: [...phoneUploadSessions],
          taskContextDrafts: [...taskContextDrafts],
          updatedAt: Date.now(),
        };
        const topics = byTopic(next);
        if (storage === 'sessionStorage') {
          // Independent shared keys avoid a read/modify/write race between
          // windows. Keep the original key for new-task and unmigrated v1 data.
          const legacy = byTopic(readDraftSnapshot(storageKey, 'localStorage'));
          let updateLegacy = false;
          for (const key of new Set([...topics.keys(), ...previousTopics.keys()])) {
            const record = topics.get(key);
            const serialized = JSON.stringify(record);
            const previous = JSON.stringify(previousTopics.get(key));
            if (serialized === previous) continue;
            const id = storageKey + ':topic:' + key;
            if (record) {
              editedTopics.add(key);
            } else {
              editedTopics.delete(key);
              // Sending or clearing this tab's draft must not delete a different
              // draft saved by another tab, even if that tab has since closed.
              const shared = key === NEW_TASK_DRAFT_KEY
                ? legacy.get(key)
                : readDraftSnapshot(id, 'localStorage') ?? legacy.get(key);
              if (JSON.stringify(shared) !== previous) continue;
            }
            if (key === NEW_TASK_DRAFT_KEY) {
              if (record) legacy.set(key, record);
              else legacy.delete(key);
              updateLegacy = true;
            } else {
              const ok = record
                ? writeStorageValue(id, serialized, 'localStorage')
                : removeStorageValue(id, 'localStorage');
              if (ok && legacy.delete(key)) updateLegacy = true;
            }
          }
          if (updateLegacy) {
            if (legacy.size) writeStorageValue(storageKey, JSON.stringify({
              ...asSnapshot(legacy), updatedAt: next.updatedAt,
            }), 'localStorage');
            else removeStorageValue(storageKey, 'localStorage');
          }
          previousTopics = topics;
        }
        if (!topics.size) removeStorageValue(storageKey, storage);
        else writeStorageValue(storageKey, JSON.stringify({ ...next, editedTopics: [...editedTopics] }), storage);
      } catch {
        // Keep the in-memory draft when a browser cannot serialize or store it.
      }
    },
    deactivate() {
      active = false;
    },
    activate() {
      if (!closed) {
        active = true;
        if (registry) registry.set(storageKey, draftStore);
      }
    },
    clearPersisted() {
      close();
      if (storageKey) {
        storageTargets(storage).forEach((target) => removeStorageValue(storageKey, target));
        if (storage === 'sessionStorage') {
          storageKeys().filter(key => key.startsWith(storageKey + ':topic:'))
            .forEach(key => removeStorageValue(key, 'localStorage'));
        }
      }
    },
    close,
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getDraftMutationStore() {
      return handoffTarget?.getDraftMutationStore?.() || handoffTarget || draftStore;
    },
    getDraftRevisionStore() {
      return handoffTarget?.getDraftRevisionStore?.() || handoffTarget || draftStore;
    },
    // Internal lifecycle seam used when a workspace creates a replacement
    // store while an earlier composer still has asynchronous callbacks.
    canHandoff() {
      return !active && !closed;
    },
    handoffTo(nextStore) {
      if (!nextStore || nextStore === draftStore || closed) return;
      handoffTarget = nextStore;
    },
  };

  if (previousStore?.canHandoff?.()) previousStore.handoffTo(draftStore);
  registry?.set(storageKey, draftStore);

  return draftStore;
}

export function readComposerInputDraft(store, key) {
  const value = typeof store?.getInputDraft === 'function'
    ? store.getInputDraft(key)
    : store?.inputDrafts?.get?.(key);
  return typeof value === 'string' ? value : '';
}

export function writeComposerInputDraft(store, key, value) {
  if (typeof store?.setInputDraft === 'function') {
    store.setInputDraft(key, value);
    markComposerDraftMutation(store, key);
    return;
  }
  const normalizedKey = normalizeDraftKey(key);
  if (!normalizedKey || typeof store?.inputDrafts?.set !== 'function') return;
  if (typeof value === 'string' && value) store.inputDrafts.set(normalizedKey, value);
  else store.inputDrafts.delete?.(normalizedKey);
  markComposerDraftMutation(store, normalizedKey);
}

export function readComposerReplyDraft(store, key) {
  return store?.getReplyDraft?.(key) || store?.replyDrafts?.get(key) || null;
}

export function writeComposerReplyDraft(store, key, reply) {
  if (!store || !key) return;
  if (store.setReplyDraft) store.setReplyDraft(key, reply);
  else {
    store.replyDrafts ??= new Map();
    if (reply) store.replyDrafts.set(key, reply);
    else store.replyDrafts.delete(key);
  }
  markComposerDraftMutation(store, key);
}

export function readComposerMentionDraft(store, key) {
  const value = typeof store?.getStructuredMentionDraft === 'function'
    ? store.getStructuredMentionDraft(key)
    : store?.structuredMentionDrafts?.get?.(key);
  return Array.isArray(value) ? [...value] : [];
}

export function writeComposerMentionDraft(store, key, value) {
  if (typeof store?.setStructuredMentionDraft === 'function') {
    store.setStructuredMentionDraft(key, value);
    markComposerDraftMutation(store, key);
    return;
  }
  const normalizedKey = normalizeDraftKey(key);
  if (!normalizedKey || typeof store?.structuredMentionDrafts?.set !== 'function') return;
  if (Array.isArray(value) && value.length > 0) {
    store.structuredMentionDrafts.set(normalizedKey, [...value]);
  } else {
    store.structuredMentionDrafts.delete?.(normalizedKey);
  }
  markComposerDraftMutation(store, normalizedKey);
}

export function readComposerAttachmentDraft(store, key) {
  const value = typeof store?.getAttachmentDraft === 'function'
    ? store.getAttachmentDraft(key)
    : store?.attachmentDrafts?.get?.(key);
  return Array.isArray(value) ? [...value] : [];
}

export function readComposerPhoneUploadSession(store, key) {
  const value = typeof store?.getPhoneUploadSession === 'function'
    ? store.getPhoneUploadSession(key)
    : store?.phoneUploadSessions?.get?.(key);
  return normalizePhoneUploadSession(value);
}

export function readComposerPhoneUploadIgnoredFileKeys(store, key) {
  return readComposerPhoneUploadSession(store, key)?.ignored_file_keys || [];
}

// Shared by every composer: removing a restored attachment must stay removed
// even after a SkillHub handoff rehydrates the draft in a fresh document.
export function markComposerPhoneUploadIgnoredFileKey(store, key, fileKey) {
  const normalizedKey = normalizeDraftKey(key);
  if (!normalizedKey || !fileKey) return;
  const session = readComposerPhoneUploadSession(store, normalizedKey);
  if (!session?.session_id) return;
  const ignored = readComposerPhoneUploadIgnoredFileKeys(store, normalizedKey);
  writeComposerPhoneUploadSession(store, normalizedKey, {
    ...session,
    ignored_file_keys: [...new Set([...ignored, fileKey])],
  });
  persistComposerDraftStore(store);
}

export function writeComposerPhoneUploadSession(store, key, value) {
  if (typeof store?.setPhoneUploadSession === 'function') {
    store.setPhoneUploadSession(key, value);
    markComposerDraftMutation(store, key);
    return;
  }
  const normalizedKey = normalizeDraftKey(key);
  if (!normalizedKey || typeof store?.phoneUploadSessions?.set !== 'function') return;
  const normalizedValue = normalizePhoneUploadSession(value);
  if (normalizedValue) store.phoneUploadSessions.set(normalizedKey, normalizedValue);
  else store.phoneUploadSessions.delete?.(normalizedKey);
  markComposerDraftMutation(store, normalizedKey);
}

export function readComposerTaskContextDraft(store, key) {
  const value = typeof store?.getTaskContextDraft === 'function'
    ? store.getTaskContextDraft(key)
    : store?.taskContextDrafts?.get?.(key);
  return normalizeTaskContext(value);
}

export function writeComposerTaskContextDraft(store, key, value) {
  if (typeof store?.setTaskContextDraft === 'function') {
    store.setTaskContextDraft(key, value);
    return;
  }
  const normalizedKey = normalizeDraftKey(key);
  if (!normalizedKey || typeof store?.taskContextDrafts?.set !== 'function') return;
  const normalizedValue = normalizeTaskContext(value);
  if (normalizedValue) store.taskContextDrafts.set(normalizedKey, normalizedValue);
  else store.taskContextDrafts.delete?.(normalizedKey);
}

export function writeComposerAttachmentDraft(store, key, value) {
  if (typeof store?.setAttachmentDraft === 'function') {
    store.setAttachmentDraft(key, value);
    markComposerDraftMutation(store, key);
    return;
  }
  const normalizedKey = normalizeDraftKey(key);
  if (!normalizedKey || typeof store?.attachmentDrafts?.set !== 'function') return;
  if (Array.isArray(value) && value.length > 0) {
    store.attachmentDrafts.set(normalizedKey, [...value]);
  } else {
    store.attachmentDrafts.delete?.(normalizedKey);
  }
  markComposerDraftMutation(store, normalizedKey);
}

export function persistComposerDraftStore(store) {
  store?.persist?.();
}

export function readComposerDraftRevision(store, key) {
  const normalizedKey = normalizeDraftKey(key);
  if (!normalizedKey) return 0;
  return revisionMapFor(revisionStoreFor(store))?.get(normalizedKey) || 0;
}

export function invalidateComposerDraftRevision(store, key) {
  const normalizedKey = normalizeDraftKey(key);
  if (!normalizedKey) return 0;
  const revisions = revisionMapFor(revisionStoreFor(store));
  if (!revisions) return 0;
  const nextRevision = (revisions.get(normalizedKey) || 0) + 1;
  revisions.set(normalizedKey, nextRevision);
  return nextRevision;
}

export function isComposerDraftRevisionCurrent(store, key, revision) {
  if (revision === undefined || revision === null) return true;
  const normalizedRevision = Number(revision);
  return Number.isFinite(normalizedRevision)
    && readComposerDraftRevision(store, key) === normalizedRevision;
}

// Unlike the invalidation revision, this counter records every message-payload
// draft write. It lets a send operation distinguish newer text or attachments
// typed while its request was in flight, even when the value is identical;
// selecting or refreshing the Agent context is tracked separately.
export function readComposerDraftMutationRevision(store, key) {
  const normalizedKey = normalizeDraftKey(key);
  if (!normalizedKey) return 0;
  return mutationMapFor(mutationStoreFor(store))?.get(normalizedKey) || 0;
}

export function markComposerDraftMutation(store, key) {
  const normalizedKey = normalizeDraftKey(key);
  if (!normalizedKey) return 0;
  const mutations = mutationMapFor(mutationStoreFor(store));
  if (!mutations) return 0;
  const nextMutation = (mutations.get(normalizedKey) || 0) + 1;
  mutations.set(normalizedKey, nextMutation);
  return nextMutation;
}

export function subscribeComposerDraftStore(store, listener) {
  if (typeof store?.subscribe !== 'function') return () => {};
  return store.subscribe(listener);
}
