import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { api } from '../api';
import { getAuthRevision, getToken } from '../auth-session';
import { artifactOpenBindingUsable, normalizeGatewayAnnotations } from '../gateway-annotations';
import { GATEWAY_ANNOTATIONS_CONTRACT } from '../utils/gateway-annotation-drafts';
import { ownedScreenshotBlock, screenshotFile } from '../utils/gateway-annotation-screenshots';
import { createAnnotationUploader, retryAnnotationRequest } from '../utils/annotation-send';
import { applicationAnnotationArrival } from '../utils/annotation-arrival';

function metadataFor(item, body) {
  const { openBinding, page, id, kind, label, target } = item;
  const metadata = normalizeGatewayAnnotations({
    contract_version: GATEWAY_ANNOTATIONS_CONTRACT,
    agent_uid: openBinding.agent_uid, app_id: openBinding.app_id, page,
    annotations: [{ id, kind, label: label || '', body, target }],
  });
  if (!metadata) throw new Error('批注内容超出限制，请缩短后重试');
  return metadata;
}

function draftEnvelope(openRef, content, metadata, blocks) {
  return { open_ref: openRef, content, gateway_annotations: metadata,
    ...(blocks.length ? { content_blocks: [{ type: 'text', text: content }, ...blocks] } : {}) };
}

// Match artifactBoundSubmitMaxBody. Size the actual JSON shape, including the
// second copy of the comment in screenshot messages and all UTF-8/JSON escapes.
const MAX_REQUEST_BYTES = 64 * 1024;
const MAX_IMAGE_KEY = `00000000_${'0'.repeat(32)}.jpeg`; // server/upload.go generateFileKey
function checkRequestSize(envelope) {
  const json = JSON.stringify({ ...envelope, client_msg_id: `ga_${'0'.repeat(36)}` });
  if (new TextEncoder().encode(json).byteLength > MAX_REQUEST_BYTES) {
    throw new Error('批注内容过长，请缩短补充说明后重试。');
  }
}

function prepareDraft(entry, extra, openRef) {
  const content = extra ? `${entry.body}\n\n共同要求：${extra}` : entry.body;
  // Before uploading, reserve the largest valid JPEG receipt for each missing
  // image. No pixel data or provisional receipt enters the actual request.
  const blocks = (entry.capture?.screenshots || []).map(image => entry.receipts.images.get(image.role)
    || ownedScreenshotBlock({ file_key: MAX_IMAGE_KEY, url: `/uploads/images/${MAX_IMAGE_KEY}`, size: 2 * 1024 * 1024 }, image));
  checkRequestSize(draftEnvelope(openRef, content, entry.metadata, blocks));
  return { entry, content };
}

// Each request owns exactly one full/crop pair. Keep receipts with that pair
// so retrying a partial upload or a lost response never duplicates a message.
async function sendDraft({ entry, content }, assertCurrent, assertLiveDraft, upload) {
  const { metadata, capture, receipts } = entry;
  const blocks = [];
  for (const image of capture?.screenshots || []) {
    assertCurrent(entry);
    if (!receipts.images.has(image.role)) {
      const uploaded = await upload(screenshotFile(image), () => assertCurrent(entry));
      // A parked task can keep its receipt. Starting another upload or
      // submitting the message still requires the original task to be active.
      assertLiveDraft(entry);
      receipts.images.set(image.role, ownedScreenshotBlock(uploaded, image));
    }
    blocks.push(receipts.images.get(image.role));
  }
  const open = assertCurrent(entry);
  const envelope = draftEnvelope(open.open_ref, content, metadata, blocks);
  checkRequestSize(envelope);
  const key = JSON.stringify(envelope);
  if (receipts.key !== key) {
    receipts.key = key;
    receipts.id = `ga_${globalThis.crypto.randomUUID()}`;
  }
  const request = { ...envelope, client_msg_id: receipts.id };
  await retryAnnotationRequest(() => api.sendArtifactAnnotations(request), () => assertCurrent(entry));
}

// Drafts live only as long as the corresponding application open. A panel
// parked in another topic keeps its batch, but cannot send it from that topic.
export function useSidebarAnnotationDrafts({
  binding, bindingRef, activeTopicRef, topic, mountedRef, inFlightRef, capture, captureRef,
  assertSelection, finishSelection, editSelection, cancelSelection, feedback,
}) {
  const [batches, setBatches] = useState(() => new Map());
  const open = binding?.openBinding;
  const key = open?.open_ref;
  const batch = open && open.topic_id === topic && !binding.signal?.aborted ? batches.get(key) : null;

  // A file card, the cloud picker and the application toolbar can all replace
  // the same iframe. Consult committed drafts even from a late agent callback.
  const batchesRef = useRef(batches);
  useLayoutEffect(() => { batchesRef.current = batches; }, [batches]);
  const parkedEditors = useRef(new Map());
  useLayoutEffect(() => {
    const item = captureRef.current;
    const origin = item?.openBinding?.topic_id;
    if (!origin || origin === topic) return;
    if (!item.signal?.aborted && item.frame?.isConnected && (item.body?.trim() || item.savedEvidence)) {
      parkedEditors.current.set(origin, item);
    }
    captureRef.current = null;
  }, [captureRef, topic]);

  const resumeEditor = useCallback(current => {
    const { topic_id: origin, open_ref: ref } = current.openBinding;
    const item = parkedEditors.current.get(origin);
    if (!item || item.openBinding.open_ref !== ref || item.frame !== current.frame) return null;
    parkedEditors.current.delete(origin);
    if (item.savedEvidence) {
      return batchesRef.current.get(ref)?.entries.includes(item.savedEvidence) ? item : null;
    }
    if (item.authRevision !== getAuthRevision() || item.token !== getToken()) return null;
    // The old frame session no longer certifies this target. Recover only
    // the writing and let a fresh selection supply the location and images.
    return { ...item, invalidated: true, restored: true };
  }, []);

  const leaving = useRef(false);
  const { confirm, notify } = feedback;
  const canLeaveApp = useCallback((targetTopic = activeTopicRef.current) => {
    const current = bindingRef.current;
    const selection = parkedEditors.current.get(targetTopic) ?? captureRef.current;
    const pending = [...batchesRef.current.values()].find(value => value.topic === targetTopic);
    if (!pending && !(selection?.openBinding?.topic_id === targetTopic && selection?.body?.trim())) return true;
    // Background arrivals must not ask the user to discard another task's work.
    if (targetTopic !== activeTopicRef.current || leaving.current) return false;
    const openRef = current?.openBinding?.open_ref;
    if (pending?.sending || inFlightRef.current.has(openRef)) {
      notify({ message: '正在发送批注，请等发送完成。' });
      return false;
    }
    leaving.current = true;
    return confirm({
      title: '放弃未发送的批注？',
      message: '离开或刷新应用会清除这次的批注草稿。',
      confirmLabel: '放弃批注', cancelLabel: '继续批注', tone: 'danger',
    }).then(confirmed => confirmed && mountedRef.current && activeTopicRef.current === targetTopic
      && bindingRef.current === current && !current?.signal?.aborted && captureRef.current === selection
      && !inFlightRef.current.has(openRef) && (!pending || batchesRef.current.get(openRef) === pending))
      .finally(() => { leaving.current = false; });
  }, [activeTopicRef, bindingRef, captureRef, confirm, inFlightRef, mountedRef, notify]);

  function forget(openRef) {
    for (const [origin, item] of parkedEditors.current) {
      if (!openRef || item.openBinding.open_ref === openRef) parkedEditors.current.delete(origin);
    }
    setBatches(current => {
      if (!openRef) return new Map();
      if (!current.has(openRef)) return current;
      const next = new Map(current);
      next.delete(openRef);
      return next;
    });
  }

  function update(fields) {
    setBatches(current => {
      const previous = current.get(key);
      if (!previous) return current;
      const next = new Map(current);
      const value = { ...previous, ...fields };
      if (value.entries.length) next.set(key, value);
      else next.delete(key);
      return next;
    });
  }

  function assertLiveDraft(entry) {
    if (!mountedRef.current || !batch || batch.authRevision !== getAuthRevision() || batch.token !== getToken()
      || !artifactOpenBindingUsable(open) || binding.signal?.aborted
      || (entry && !batchesRef.current.get(key)?.entries.includes(entry))) {
      throw new Error('应用或会话已失效，请回到原任务重新打开应用并批注');
    }
  }

  function assertCurrent(entry) {
    assertLiveDraft(entry);
    const current = bindingRef.current;
    if (activeTopicRef.current !== open.topic_id) {
      throw new Error('切换任务后已暂停发送，请在原任务中继续发送。');
    }
    if (current?.signal?.aborted
      || current?.openBinding?.open_ref !== key || current.appId !== open.app_id
      || current.agentUid !== open.agent_uid) {
      throw new Error('应用或会话已失效，请回到原任务重新打开应用并批注');
    }
    return open;
  }

  function stage(item, body, evidence) {
    if (inFlightRef.current.has(key)) throw new Error('批注正在发送，请稍候');
    const editing = item.savedEvidence;
    const source = editing ? assertCurrent() : assertSelection(item);
    if (source.open_ref !== key || item !== captureRef.current
      || (editing && !batch.entries.includes(editing))) throw new Error('请重新选择批注位置');
    const entries = batch?.entries || [];
    if (!editing && entries.length >= 20) throw new Error('一次最多添加 20 条批注，请先发送或删除部分批注');
    if (evidence && (evidence.screenshots?.length !== 2 || evidence.screenshots[0].role !== 'full'
      || evidence.screenshots[1].role !== 'crop')) throw new Error('截图尚未完成，请等待或重试');
    const entry = {
      id: item.captureKey, body, metadata: metadataFor(item, body),
      arrival: editing ? null : applicationAnnotationArrival(item),
      capture: evidence, thumbnail: evidence?.screenshots[1].data_url,
      receipts: editing && editing.capture === evidence ? editing.receipts : { images: new Map() },
    };
    const rows = editing ? entries.map(row => row === editing ? entry : row) : [...entries, entry];
    if (batch) update({ entries: rows, error: '' });
    else setBatches(current => new Map(current).set(key, {
      topic, entries: rows, supplement: '', sent: 0, authRevision: item.authRevision, token: item.token,
    }));
    finishSelection(!editing);
  }

  function onEdit(id) {
    if (inFlightRef.current.has(key) || captureRef.current) return;
    const entry = batch.entries.find(row => row.id === id);
    if (!entry) return;
    const [selection] = entry.metadata.annotations;
    editSelection({ ...selection, captureKey: id, frame: binding.frame, openBinding: open,
      page: entry.metadata.page, savedEvidence: entry });
  }

  function onRemove(id) {
    if (inFlightRef.current.has(key)) return;
    if (captureRef.current?.savedEvidence?.id === id) cancelSelection();
    update({ entries: batch.entries.filter(entry => entry.id !== id), error: '' });
  }

  async function onSend() {
    if (inFlightRef.current.has(key) || captureRef.current || !batch?.entries.length) return;
    inFlightRef.current.add(key);
    cancelSelection();
    update({ sending: true, error: '' });
    const extra = batch.supplement.trim();
    let sent = 0;
    try {
      // Check the whole batch before the first upload, even if only a later
      // annotation is too large for the shared note.
      const drafts = batch.entries.map(entry => prepareDraft(entry, extra, key));
      const upload = createAnnotationUploader(file => api.uploadFile(file, 'image'));
      for (const draft of drafts) {
        await sendDraft(draft, assertCurrent, assertLiveDraft, upload);
        if (!mountedRef.current || batch.authRevision !== getAuthRevision() || batch.token !== getToken()) return;
        sent++;
        update({ entries: batch.entries.slice(sent), sent: batch.sent + sent });
      }
      if (activeTopicRef.current === topic && bindingRef.current?.openBinding?.open_ref === key) {
        feedback.notify({ tone: 'success', message: '批注已发送至原会话' });
      }
    } catch (error) {
      if (mountedRef.current) {
        const progress = batch.sent + sent ? `已发送 ${batch.sent + sent} 条，其余批注已保留。` : '';
        update({ sending: false, error: progress + (error.message || '发送失败，请重试') });
      }
    } finally {
      inFlightRef.current.delete(key);
      if (sent && mountedRef.current && batch.authRevision === getAuthRevision()) {
        window.dispatchEvent(new Event('cc:data-changed'));
      }
    }
  }

  return { forget, stage, canLeaveApp, resumeEditor, summary: batch && {
    entries: batch.entries.map((entry, index) => ({ ...entry, number: batch.sent + index + 1 })),
    supplement: batch.supplement, sending: Boolean(batch.sending),
    progress: `正在发送批注 ${batch.sent + 1}/${batch.sent + batch.entries.length}…`,
    error: batch.error, previewEvidence: true, hasUnsavedComment: Boolean(capture),
    editingId: capture?.savedEvidence?.id, canSend: !batch.sending && !capture,
    setSupplement: supplement => update({ supplement }), onEdit, onRemove, onSend,
  } };
}
