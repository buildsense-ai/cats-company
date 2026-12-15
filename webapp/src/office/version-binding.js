import {
  buildFileVersionBindingRequest, buildOfficeUpdateMessage, officeBytesToFile, OFFICE_SYNC_NOTICE,
} from './save.js';
import { readStorageValue, writeStorageValue, storageKeys, removeStorageValue } from '../utils/storage-access';

export const OFFICE_VERSION_STORAGE_PREFIX = 'office.fileVersion.';
export const OFFICE_LOCAL_SAVE_NOTICE = '已保存最新版，仅本机可见；关掉重开会回到旧版';
export const OFFICE_SERVER_UNSUPPORTED_NOTICE = '已保存到本机；服务器版本记录未启用，关掉重开会回到旧版';
export const OFFICE_VERSION_UNSUPPORTED_CODE = 'office-version-unsupported';
export const OFFICE_UNSYNCED_NOTICE = '已保存最新版，但尚未发给小八；会话里仍是旧附件';
export { OFFICE_SYNC_NOTICE };

const OFFICE_EXT = /\.(docx|pptx)$/i;

function positiveInteger(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function nonNegativeInteger(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

function cleanString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function fileNameFromURL(value) {
  const raw = cleanString(value).split(/[?#]/)[0];
  if (!raw) return '';
  try {
    return decodeURIComponent(new URL(raw, 'https://app.catsco.cc').pathname.split('/').pop() || '');
  } catch {
    return raw.split('/').pop() || '';
  }
}

function fileExtension(file) {
  const name = cleanString(file?.name);
  const key = cleanString(file?.file_key);
  const explicit = /\.(docx|pptx)$/i.exec(name) || /\.(docx|pptx)$/i.exec(key);
  if (explicit) return explicit[1].toLowerCase();
  const mime = cleanString(file?.mime_type).toLowerCase();
  if (mime.includes('wordprocessingml')) return 'docx';
  if (mime.includes('presentationml')) return 'pptx';
  const url = cleanString(file?.url).split(/[?#]/)[0];
  const fromURL = /\.(docx|pptx)$/i.exec(url);
  return fromURL ? fromURL[1].toLowerCase() : '';
}

export function isOfficeVersionFile(file) {
  const ext = fileExtension(file);
  return Boolean(ext && OFFICE_EXT.test(`x.${ext}`));
}

export function officeVersionSource(file) {
  const annotation = file?.annotation_source || {};
  const stored = file?.office_version_source || {};
  const topicID = cleanString(annotation.topic_id || stored.topic_id || file?.topic_id);
  const messageID = positiveInteger(
    annotation.message_id ?? stored.source_message_id ?? stored.message_id ?? file?.source_message_id,
  );
  const attachmentIndex = nonNegativeInteger(
    annotation.attachment_index ?? stored.source_attachment_index
      ?? file?.source_attachment_index,
  );
  if (!topicID || messageID === null || attachmentIndex === null) return null;
  const sourceFileKey = cleanString(
    stored.source_file_key || annotation.file_key || file?.file_key || fileNameFromURL(file?.url),
  );
  return {
    topic_id: topicID,
    source_message_id: messageID,
    source_attachment_index: attachmentIndex,
    source_file_key: sourceFileKey,
  };
}

export function latestVersionFromUpload(uploaded) {
  const latest = {
    file_key: cleanString(uploaded?.file_key),
    url: cleanString(uploaded?.url),
    name: cleanString(uploaded?.name),
    size: Number(uploaded?.size) || 0,
    mime_type: cleanString(uploaded?.mime_type),
  };
  if (!latest.url) throw new Error('上传结果缺少地址');
  if (!latest.file_key) {
    try {
      latest.file_key = decodeURIComponent(
        new URL(latest.url, 'https://app.catsco.cc').pathname.split('/').pop() || '',
      );
    } catch {
      latest.file_key = latest.url.split(/[?#]/)[0].split('/').pop() || '';
    }
  }
  return latest;
}

export function officeUserPrefix(uid) {
  return `${OFFICE_VERSION_STORAGE_PREFIX}v2.${encodeURIComponent(uid || 'guest').replaceAll('.', '%2E')}.`;
}

let versionSession = 0;

export function clearOfficeVersionsForUser(uid, storage = 'localStorage') {
  if (!uid) return;
  versionSession += 1;
  const prefix = officeUserPrefix(uid);
  for (const key of storageKeys(storage)) {
    if (key.startsWith(prefix)) removeStorageValue(key, storage);
  }
}

export function localVersionStorageKey(source, uid) {
  if (!source) return '';
  return `${officeUserPrefix(uid)}${encodeURIComponent(source.topic_id)}`
    + `.${source.source_message_id}.${source.source_attachment_index}`;
}

export function writeLocalVersionBinding(source, latest, storage = 'localStorage', uid, pending = true) {
  const key = localVersionStorageKey(source, uid);
  if (!key) return false;
  return writeStorageValue(key, JSON.stringify({
    source,
    pending,
    latest: latestVersionFromUpload(latest),
    // Stamped so the conversation can keep only the newest save of one document. Without
    // it, saving the same file five times left five records and every later message
    // carried five copies of the same document.
    savedAt: Date.now(),
  }), storage);
}

export function readLocalVersionBinding(source, storage = 'localStorage', uid) {
  const key = localVersionStorageKey(source, uid);
  if (!key) return null;
  const raw = readStorageValue(key, storage);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed?.latest?.url) return null;
    return latestVersionFromUpload(parsed.latest);
  } catch {
    return null;
  }
}

function latestFromBinding(binding) {
  if (!binding) return null;
  const latest = binding.latest || binding;
  if (!latest.latest_url && !latest.url) return null;
  return latestVersionFromUpload({
    file_key: latest.latest_file_key ?? latest.file_key,
    url: latest.latest_url ?? latest.url,
    name: latest.latest_name ?? latest.name,
    size: latest.latest_size ?? latest.size,
    mime_type: latest.latest_mime_type ?? latest.mime_type,
  });
}

function sameLatest(a, b) {
  if (!a || !b) return false;
  if (a.file_key && b.file_key) return a.file_key === b.file_key;
  return a.url === b.url;
}

export function applyOfficeLatestVersion(file, source, latest) {
  if (!file || !latest) return file;
  const changed = !sameLatest(file, latest);
  return {
    ...file,
    name: latest.name || file.name,
    url: latest.url,
    file_key: latest.file_key,
    size: latest.size,
    mime_type: latest.mime_type || file.mime_type,
    office_version_source: source || file.office_version_source,
    office_latest: latest,
    office_version_unsynced: changed || Boolean(file.office_version_unsynced),
    annotation_source: changed ? undefined : file.annotation_source,
  };
}

export async function resolveLatestOfficeVersion(file, getBinding, storage = 'localStorage', uid) {
  if (!file || !isOfficeVersionFile(file)) return file;
  const source = officeVersionSource(file);
  if (!source) return file;
  // A lookup is not a new edit. Never overwrite a pending local revision
  // with a delayed read of the server's previous version.
  const key = localVersionStorageKey(source, uid);
  const initial = readStorageValue(key, storage);
  const session = versionSession;
  if (typeof getBinding === 'function') {
    try {
      const binding = await getBinding(source);
      if (session !== versionSession) return file;
      const latest = latestFromBinding(binding);
      if (latest) {
        const current = readStorageValue(key, storage);
        if (current === initial && !JSON.parse(current || 'null')?.pending) {
          writeLocalVersionBinding(source, latest, storage, uid, false);
        } else {
          const local = readLocalVersionBinding(source, storage, uid);
          if (local) return applyOfficeLatestVersion(file, source, local);
        }
        return applyOfficeLatestVersion(file, source, latest);
      }
    } catch {
      // A server outage falls through to the last successful local pointer below.
    }
  }
  const local = readLocalVersionBinding(source, storage, uid);
  return local ? applyOfficeLatestVersion(file, source, local) : file;
}

export async function performQuietOfficeSave({
  file, bytes, fileName, family, topicId, uploadFile, upsertBinding, sendMessage,
  requirement = '', slideCount, changedParts, storage = 'localStorage', uid, isCurrent = () => true,
}) {
  if (!bytes?.byteLength) throw new Error('没有可保存的内容');
  if (!topicId) throw new Error('缺少会话');
  const source = officeVersionSource(file);
  const key = localVersionStorageKey(source, uid);
  const initial = key && readStorageValue(key, storage);
  const wrapped = officeBytesToFile(bytes, fileName, family);
  const uploaded = await uploadFile(wrapped, 'file');
  if (!isCurrent()) throw new Error('登录已变更，请重新打开文档');
  const latest = latestVersionFromUpload(uploaded);

  // When the user typed something to send along, the message itself carries the new file,
  // so 小八 reads the edited version on its next turn without a separate pointer to keep in
  // sync. The source→latest pointer stays the path for a silent save with no message.
  const ask = typeof requirement === 'string' ? requirement.trim() : '';
  if (ask) {
    if (typeof sendMessage !== 'function') throw new Error('当前会话无法发送消息');
    const message = buildOfficeUpdateMessage({
      uploaded,
      originalName: fileName || file?.name,
      family,
      slideCount,
      changedParts,
      requirement: ask,
    });
    const result = await sendMessage(topicId, {
      type: 'text',
      content: message.content,
      content_blocks: message.content_blocks,
    });
    if (!result) throw new Error('消息未发送成功');
    if (source && isCurrent() && readStorageValue(key, storage) === initial) {
      writeLocalVersionBinding(source, latest, storage, uid, false);
    }
    return {
      source,
      latest,
      uploaded,
      binding: null,
      sent: result,
      messageSent: true,
      localOnly: false,
      notice: OFFICE_SYNC_NOTICE,
      nextFile: applyOfficeLatestVersion(file, source, latest),
    };
  }

  let binding = null;
  if (source) {
    // Write the local pointer BEFORE talking to the server.
    //
    // The old order was upsert-then-write, so a backend without the version route threw
    // before the pointer existed. Reopening then had nothing to resolve against and fell
    // back to the original attachment, which is why an edit looked lost even in the same
    // browser. The pointer is cheap to write and is the only thing that makes the new
    // version reachable again.
    writeLocalVersionBinding(source, latest, storage, uid);
    try {
      const request = buildFileVersionBindingRequest(source, latest, topicId);
      binding = await upsertBinding(request);
    } catch (err) {
      // Distinguish "this backend has no such route" from "the request failed". Both leave
      // the user with a locally reachable version, but only the second one is worth
      // retrying, and saying so is the difference between a bug report and noise.
      const unsupported = err?.code === OFFICE_VERSION_UNSUPPORTED_CODE;
      return {
        source,
        latest,
        uploaded,
        binding: null,
        messageSent: false,
        localOnly: true,
        serverUnsupported: unsupported,
        serverFailed: !unsupported,
        notice: unsupported ? OFFICE_SERVER_UNSUPPORTED_NOTICE : OFFICE_LOCAL_SAVE_NOTICE,
        nextFile: applyOfficeLatestVersion(file, source, latest),
      };
    }
  }
  return {
    source,
    latest,
    uploaded,
    binding,
    messageSent: false,
    localOnly: !source,
    notice: source ? OFFICE_UNSYNCED_NOTICE : OFFICE_LOCAL_SAVE_NOTICE,
    // Compare against the file the user actually opened. Replacing its key first would
    // make every quiet save look like "same version" and leave annotations pointing at
    // the immutable source attachment.
    nextFile: applyOfficeLatestVersion(file, source, latest),
  };
}

export async function performExplicitOfficeSync({
  file, latestVersion, family, topicId, sendMessage, slideCount, changes,
}) {
  if (!topicId) throw new Error('缺少会话');
  const latest = latestFromBinding({ latest: latestVersion });
  if (!latest) throw new Error('还没有可同步的最新版');
  const message = buildOfficeUpdateMessage({
    uploaded: latest,
    originalName: file?.name || latest.name,
    family,
    slideCount,
    changedParts: Array.isArray(changes) ? changes.length : 0,
  });
  const result = await sendMessage(topicId, {
    type: 'text',
    content: message.content,
    content_blocks: message.content_blocks,
  });
  return { latest, message, result };
}
