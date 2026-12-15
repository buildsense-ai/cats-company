// Versions the user saved but never sent to the agent.
//
// A save uploads the edited bytes and remembers the new file as "latest for this source".
// Nothing is posted to the conversation, so the agent still sees the old attachment. The
// user's next message is the natural moment to hand the newest file over: they are already
// talking about it, and attaching it then costs no extra message.
//
// This module only reads and clears those local records; it never uploads.

import {
  officeUserPrefix, latestVersionFromUpload, localVersionStorageKey,
} from './version-binding.js';
import { readStorageValue, writeStorageValue, removeStorageValue, storageKeys } from '../utils/storage-access';

function parseEntry(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    const source = parsed?.source;
    const latest = parsed?.latest;
    if (!source || !latest?.url || parsed.pending === false) return null;
    return {
      source,
      latest: latestVersionFromUpload(latest),
      savedAt: Number(parsed?.savedAt) || 0,
    };
  } catch {
    return null;
  }
}

/** Every unsent saved version belonging to one conversation, newest last. */
export function listPendingVersions(topicId, storage = 'localStorage', uid) {
  const topic = String(topicId || '');
  if (!topic) return [];
  const found = [];
  for (const key of storageKeys(storage)) {
    if (!key.startsWith(officeUserPrefix(uid))) continue;
    const snapshot = readStorageValue(key, storage);
    const entry = parseEntry(snapshot);
    if (!entry) continue;
    if (String(entry.source.topic_id || '') !== topic) continue;
    found.push({ ...entry, key, snapshot });
  }
  return found;
}

// An immutable source identifies a document, even when names collide.
function documentIdentity(entry) {
  const source = entry?.source;
  return source ? localVersionStorageKey(source) : entry;
}

/**
 * Keep only the newest save per document.
 *
 * `superseded` still has to be cleared after a send, otherwise those records keep their
 * place in storage and reappear as extra attachments on a later message.
 */
export function collapsePendingVersions(entries) {
  const byDocument = new Map();
  const superseded = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    const id = documentIdentity(entry);
    const kept = byDocument.get(id);
    if (!kept) {
      byDocument.set(id, entry);
      continue;
    }
    const newer = (entry.savedAt || 0) >= (kept.savedAt || 0) ? entry : kept;
    superseded.push(newer === entry ? kept : entry);
    byDocument.set(id, newer);
  }
  return { latest: [...byDocument.values()], superseded };
}

/** The records a message would actually carry: at most one per document. */
export function listPendingVersionDocuments(topicId, storage = 'localStorage', uid) {
  return collapsePendingVersions(listPendingVersions(topicId, storage, uid));
}

/** Drop the record once the file has travelled to the conversation. */
export function markVersionSynced(source, storage = 'localStorage') {
  const key = localVersionStorageKey(source);
  if (!key) return false;
  return removeStorageValue(key, storage);
}

/** Clear the carried records plus the older saves they replaced. */
export function markVersionsSynced(entries, storage = 'localStorage') {
  let cleared = 0;
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry?.snapshot || readStorageValue(entry.key, storage) !== entry.snapshot) continue;
    const saved = JSON.parse(entry.snapshot);
    if (writeStorageValue(entry.key, JSON.stringify({ ...saved, pending: false }), storage)) cleared += 1;
  }
  return cleared;
}

/**
 * Attachment drafts for the composer.
 *
 * The composer expects `{ type, name, content: { payload } }`, which is the shape
 * `buildAtomicContentBlocks` reads. A file the user already attached by hand is skipped so
 * the same bytes are not sent twice.
 */
export function pendingVersionAttachments(topicId, existing = [], storage = 'localStorage', uid) {
  const seen = new Set(
    (existing || [])
      .map(item => String(item?.content?.payload?.url || item?.url || ''))
      .filter(Boolean),
  );
  const attachments = [];
  const { latest } = listPendingVersionDocuments(topicId, storage, uid);
  for (const entry of latest) {
    const file = entry.latest;
    if (!file?.url || seen.has(file.url)) continue;
    seen.add(file.url);
    attachments.push({
      type: 'file',
      name: file.name,
      content: {
        payload: {
          file_key: file.file_key,
          url: file.url,
          name: file.name,
          size: file.size,
          mime_type: file.mime_type,
        },
      },
    });
  }
  return attachments;
}