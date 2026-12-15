import { useState } from 'react';
import { api } from '../api';
import { getAuthRevision, getToken } from '../auth-session';
import { artifactOpenBindingUsable, normalizeGatewayAnnotations } from '../gateway-annotations';
import { GATEWAY_ANNOTATIONS_CONTRACT } from '../utils/gateway-annotation-drafts';
import { ownedScreenshotBlock, screenshotFile } from '../utils/gateway-annotation-screenshots';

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

// Each request owns exactly one full/crop pair. Keep receipts with that pair
// so retrying a partial upload or a lost response never duplicates a message.
async function sendDraft(entry, content, assertCurrent) {
  const { metadata, capture, receipts } = entry;
  const blocks = [];
  for (const image of capture?.screenshots || []) {
    assertCurrent();
    if (!receipts.images.has(image.role)) {
      const uploaded = await api.uploadFile(screenshotFile(image), 'image');
      assertCurrent();
      receipts.images.set(image.role, ownedScreenshotBlock(uploaded, image));
    }
    blocks.push(receipts.images.get(image.role));
  }
  const open = assertCurrent();
  const envelope = { open_ref: open.open_ref, content, gateway_annotations: metadata,
    ...(blocks.length ? { content_blocks: [{ type: 'text', text: content }, ...blocks] } : {}) };
  const key = JSON.stringify(envelope);
  if (receipts.key !== key) {
    receipts.key = key;
    receipts.id = `ga_${globalThis.crypto.randomUUID()}`;
  }
  await api.sendArtifactAnnotations({ ...envelope, client_msg_id: receipts.id });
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

  function forget(openRef) {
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

  function assertCurrent() {
    const current = bindingRef.current;
    if (!mountedRef.current || !batch || batch.authRevision !== getAuthRevision() || batch.token !== getToken()
      || !artifactOpenBindingUsable(open) || binding.signal?.aborted || current?.signal?.aborted
      || current?.openBinding?.open_ref !== key || current.appId !== open.app_id
      || current.agentUid !== open.agent_uid || activeTopicRef.current !== open.topic_id) {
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
      capture: evidence, thumbnail: evidence?.screenshots[1].data_url,
      receipts: editing && editing.capture === evidence ? editing.receipts : { images: new Map() },
    };
    const rows = editing ? entries.map(row => row === editing ? entry : row) : [...entries, entry];
    if (batch) update({ entries: rows, error: '' });
    else setBatches(current => new Map(current).set(key, {
      entries: rows, supplement: '', sent: 0, authRevision: item.authRevision, token: item.token,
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
      for (const entry of batch.entries) {
        const content = extra ? `${entry.body}\n\n共同要求：${extra}` : entry.body;
        await sendDraft(entry, content, assertCurrent);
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

  return { forget, stage, summary: batch && {
    entries: batch.entries, supplement: batch.supplement, sending: Boolean(batch.sending),
    error: batch.error, previewEvidence: true, hasUnsavedComment: Boolean(capture),
    editingId: capture?.savedEvidence?.id, canSend: !batch.sending && !capture,
    setSupplement: supplement => update({ supplement }), onEdit, onRemove, onSend,
  } };
}
