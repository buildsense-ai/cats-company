import { fileAnnotationPreviewFile } from '../utils/file-annotations';
import { boundOfficeAlternative } from '../office/latest-attachment';
import { officeVersionSource } from '../office/version-binding';

// The active conversation supplies only its loaded, visible history. Never look
// up a filename in a global file list or turn a publish number into a URL.
function attachments(message) {
  const blocks = message.content_blocks;
  if (Array.isArray(blocks) && blocks.length) return blocks;
  if (!['image', 'file'].includes(message.msg_type)) return [];
  try {
    let content = message.content;
    for (let i = 0; i < 2 && typeof content === 'string'; i++) content = JSON.parse(content);
    return [{ type: message.msg_type, payload: content?.payload || content }];
  } catch { return []; }
}

export function comparisonSource(message, topic) {
  const id = Number(message?.seq_id || message?.id);
  if (!topic || (message?.topic_id && message.topic_id !== topic)
    || !Number.isSafeInteger(id) || id < 1 || message?._pending || message?._streaming
    || message?._failed || message?.deleted_at || message?._deleted) return null;
  return { topic, id, created: message.created_at };
}

export function restoreAttachment(bookmark, topic, messages) {
  if (!bookmark || !Number.isSafeInteger(bookmark.index) || !Array.isArray(messages)) return null;
  const message = messages.find(row => comparisonSource(row, topic)?.id === bookmark.messageId);
  if (!message) return null;
  const block = attachments(message).filter(row => ['file', 'image'].includes(row?.type) && row.payload)[bookmark.index];
  if (!block) return null;
  const { name, url, type, size, mime_type, file_key } = fileAnnotationPreviewFile(block.payload, block.type);
  let resource;
  try { resource = new URL(url, window.location.origin); } catch { return null; }
  if (resource.origin !== window.location.origin || !/^\/uploads\/(files|images)\//.test(resource.pathname)) return null;
  return { name, url, type, size, mime_type, file_key,
    annotation_source: { topic_id: topic, message_id: bookmark.messageId, attachment_index: bookmark.index } };
}

function record(source, index, file, describe) {
  const preview = describe(file);
  if (!preview) return null;
  const { topic, id, created } = source;
  return { ...preview, file, topic, id, created, index, key: JSON.stringify([topic, id, index, preview.src]) };
}

function alternatives(current, records) {
  if (!current) return null;
  const seen = new Set([current.src.split('?')[0]]);
  const choices = [];
  // An annotation batch is already in reading order. Ordinary files are newest first.
  for (const entry of current.displayName ? records : records.reverse()) {
    if (!entry || entry.kind !== current.kind) continue;
    const path = entry.src.split('?')[0];
    if (seen.has(path)) continue;
    seen.add(path);
    choices.push(entry);
  }
  return choices.length ? { current, choices } : null;
}

export function galleryComparison(item, items, topic, describe) {
  if (!topic || item?.source?.topic !== topic) return null;
  const records = items.map(row => {
    if (row.source?.topic !== topic || !row.payload?.url) return null;
    const entry = record(row.source, row.attachmentIndex, fileAnnotationPreviewFile(row.payload, 'image'), describe);
    if (entry && row.position) entry.displayName = `第 ${row.position} 处 · ${row.view}`;
    return entry;
  });
  return alternatives(records[items.indexOf(item)], records);
}

export function fileComparison(file, messages, topic, describe) {
  const source = officeVersionSource(file);
  if (!topic || source?.topic_id !== topic || !Array.isArray(messages)) return null;
  const opened = describe(file);
  if (!opened) return null;
  const records = [];
  let current;
  for (const message of messages) {
    const origin = comparisonSource(message, topic);
    if (!origin) continue;
    let index = 0;
    for (const block of attachments(message)) {
      if (!['file', 'image'].includes(block?.type) || !block.payload) continue;
      const payload = fileAnnotationPreviewFile(block.payload, block.type);
      const entry = record(origin, index++, payload, describe);
      if (!entry || entry.kind !== opened.kind) continue;
      records.push(entry);
      if (origin.id === source.source_message_id && entry.index === source.source_attachment_index) {
        current = entry;
      }
    }
  }
  if (!current) return null;
  // Resolve against the original persisted block even when viewing its saved
  // revision. A message cannot provide its own source or revision binding.
  if (opened.kind === 'docx' || opened.kind === 'pptx') {
    const original = { ...current.file, office_version_source: undefined, annotation_source: {
      topic_id: topic, message_id: current.id, attachment_index: current.index,
    } };
    const revision = boundOfficeAlternative(original, file.annotation_source ? file.office_revision : file);
    if (revision && (!file.annotation_source || current.src === opened.src)) {
      const latest = record(current, current.index, revision, describe);
      if (latest?.kind === current.kind && latest.src !== current.src) return { current, latest };
    }
  }
  return current.src === opened.src ? alternatives(current, records) : null;
}

export function comparisonPair({ current, latest, choices }, key) {
  if (latest) return { before: current, after: latest, bound: true };
  const other = choices.find(entry => entry.key === key);
  if (!other) return null;
  return other.id < current.id || (other.id === current.id && other.index < current.index)
    ? { before: other, after: current } : { before: current, after: other };
}
