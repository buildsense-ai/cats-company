import { api } from '../api';
import { normalizeGatewayAnnotations } from '../gateway-annotations';
import { createAnnotationUploader, retryAnnotationRequest } from './annotation-send';
import { ownedScreenshotBlock, screenshotFile } from './gateway-annotation-screenshots';

// Reserve a full-size upload receipt before sending any bytes. The binding
// endpoint limits the encoded request (including duplicate text) to 64 KiB.
const maxKey = `00000000_${'0'.repeat(32)}.jpeg`;
const reserved = { file_key: maxKey, url: `/uploads/images/${maxKey}`, size: 2 * 1024 * 1024 };

export async function sendApplicationAnnotationBatch({
  open, entries, extra, assertCurrent, assertLiveDraft = assertCurrent, onProgress,
}) {
  for (const entry of entries) assertCurrent(entry);
  const first = entries[0];
  const { page } = first.metadata;
  const multiple = entries.length > 1;
  for (const { metadata } of entries) {
    if (metadata.agent_uid !== open.agent_uid || metadata.app_id !== open.app_id
      || metadata.page?.path !== page?.path || metadata.page?.revision !== page?.revision) {
      throw Error('批注来自不同页面或版本，请分开发送。');
    }
  }
  const doc = normalizeGatewayAnnotations({
    ...first.metadata, annotations: entries.map(entry => entry.metadata.annotations[0]),
  });
  if (Array.from(extra).length > 2000) throw Error('补充说明不能超过 2000 字，请缩短后发送。');
  if (!doc) throw Error('请检查是否有重复选区，或缩短批注。批注和定位信息合计不能超过 16 KiB。');
  // The agent receives the structured comments separately. Send the shared
  // instruction once, retaining the legacy display text for a single note.
  const content = multiple ? (extra || `应用标注 · ${entries.length} 处`)
    : first.body + (extra ? `\n\n共同要求：${extra}` : '');
  const sources = entries.flatMap((entry, index) => (entry.capture?.screenshots || []).map(image => ({
    entry, image, id: doc.annotations[index].id,
  })));
  function envelope(preflight) {
    const images = sources.map(({ entry, image, id }) => {
      const block = entry.receipts.images.get(image.role) || (preflight && ownedScreenshotBlock(reserved, image));
      if (!block) throw Error('截图尚未准备完成，请重试。');
      return multiple ? { ...block, payload: { ...block.payload, annotation_id: id } } : block;
    });
    const data = { open_ref: open.open_ref, content, gateway_annotations: doc,
      ...(images.length ? { content_blocks: [{ type: 'text', text: content }, ...images] } : {}) };
    const raw = JSON.stringify({ ...data, client_msg_id: `ga_${'0'.repeat(36)}` });
    if (new TextEncoder().encode(raw).byteLength > 64 * 1024) throw Error('批注和截图引用合计超过 64 KiB，请缩短说明或减少批注后重试。');
    return data;
  }
  envelope(true);
  const upload = createAnnotationUploader(file => api.uploadFile(file, 'image'));
  for (const [i, { entry, image }] of sources.entries()) {
    assertCurrent(entry);
    if (entry.receipts.images.has(image.role)) continue;
    onProgress?.(`正在准备截图 ${i + 1}/${sources.length}…`);
    const result = await upload(screenshotFile(image), () => assertCurrent(entry));
    // A parked sidebar may retain this receipt but cannot continue sending.
    assertLiveDraft(entry);
    entry.receipts.images.set(image.role, ownedScreenshotBlock(result, image));
  }
  const check = () => entries.forEach(entry => assertCurrent(entry));
  check();
  const request = envelope(false);
  // A renewed binding for the same topic must not create a second message on
  // retry. Changes to the selection, screenshots or text start a new attempt.
  const key = JSON.stringify([open.topic_id, doc, content, request.content_blocks]);
  const receipt = first.receipts;
  if (receipt.key !== key) {
    receipt.id = `ga_${globalThis.crypto.randomUUID()}`;
    receipt.key = key;
  }
  onProgress?.(`正在发送 ${entries.length} 条批注…`);
  return retryAnnotationRequest(() => api.sendArtifactAnnotations({ ...request, client_msg_id: receipt.id }), check);
}
