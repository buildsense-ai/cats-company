import React, { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api', () => ({ resolveMediaURL: value => value }));
vi.mock('./avatar', () => ({ default: () => <span /> }));
vi.mock('./mobile-pdf-preview', () => ({ default: () =>
  <div data-file-annotation-pdf-active-page="2">
    {[1, 2].map(page => <canvas key={page} width={800} height={600} data-file-annotation-surface="pdf"
      data-file-annotation-page={page} data-file-annotation-ready="true" />)}
  </div> }));
vi.mock('../utils/file-preview-dom-screenshots', () => ({
  captureFilePreviewDOM: vi.fn(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 800; canvas.height = 600;
    return { canvas, box: { x: 0, y: 0, width: 800, height: 600 },
      selected: { x: 100, y: 100, width: 100, height: 40 } };
  }),
}));
import ChatMessage, { FilePreviewPanel } from './chat-message';

// Exercise the real message -> preview -> editor chain. In particular, do not
// fabricate payload.type or replace SpreadsheetPreview with annotated fake DOM.
function FileAnnotationFlow({ message, api, onDraftSummaryChange, sendInChat = false }) {
  const [file, setFile] = useState(null);
  return <>
    <ChatMessage message={message} isSelf={false} onPreviewFile={setFile} />
    <FilePreviewPanel file={file} annotationApi={api} onClose={() => setFile(null)}
      onFileAnnotationDraftSummaryChange={onDraftSummaryChange} fileAnnotationSendInChat={sendInChat} />
  </>;
}

let container;
let root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn(), strokeRect: vi.fn() });
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,/9j/2Q==');
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function button(text) {
  const found = [...container.querySelectorAll('button')].find(item => item.textContent.includes(text));
  expect(found).toBeDefined();
  return found;
}

function typeComment(text) {
  const input = container.querySelector('.file-annotation-popover textarea');
  expect(input).not.toBeNull();
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, text);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

async function openFile({ name, mime, text, legacy = false }) {
  const payload = { name, url: `/uploads/files/${name}`, mime_type: mime, size: new TextEncoder().encode(text).length };
  const source = { ...payload, type: 'file', topic_id: 'p2p_7_9', message_id: 42, attachment_index: 0, version: 'a'.repeat(64) };
  const api = {
    openFileAnnotationBinding: vi.fn(async () => ({ open_ref: 'fob_test', source })),
    revokeFileAnnotationBinding: vi.fn(async () => ({})),
    sendFileAnnotations: vi.fn(async () => ({ seq_id: 43 })),
    uploadImage: vi.fn(async file => {
      const file_key = `capture-${crypto.randomUUID()}.jpg`;
      return { file_key, url: `/uploads/images/${file_key}`, size: file.size, mime_type: 'image/jpeg' };
    }),
  };
  const message = { id: 42, topic_id: 'p2p_7_9', from_uid: 9, created_at: '2026-10-10T00:00:00Z',
    ...(legacy
      ? { msg_type: 'file', content: JSON.stringify({ type: 'file', payload }) }
      : { msg_type: 'text', content: '', content_blocks: [{ type: 'text', text: 'Source' }, { type: 'file', payload }] }),
  };
  vi.stubGlobal('fetch', vi.fn(async () => new Response(text, { status: 200 })));
  await act(async () => root.render(<FileAnnotationFlow message={message} api={api} />));
  await act(async () => container.querySelector('button[title="预览文件"]').click());
  return { api, source };
}

async function submitComment(text) {
  const dialog = container.querySelector('.file-annotation-popover');
  expect(dialog).not.toBeNull();
  expect(getComputedStyle(dialog).display).not.toBe('none');
  await act(async () => typeComment(text));
  await act(async () => button('添加批注').click());
  await act(async () => button('发送 1 条批注').click());
}

describe('file annotation production component flow', () => {
  it('captures a PDF merged with a later reply using its original message and attachment index', async () => {
    const payload = { name: 'report.pdf', url: '/uploads/files/report.pdf', size: 123, mime_type: 'application/pdf' };
    const photo = { name: 'photo.png', url: '/uploads/images/photo.png', size: 456 };
    const original = { id: 42, seq_id: 42, topic_id: 'p2p_7_9', from_uid: 9,
      content_blocks: [{ type: 'text', text: '附件' }, { type: 'image', payload: photo }, { type: 'file', payload }] };
    const final = { id: 99, seq_id: 99, topic_id: 'p2p_7_9', from_uid: 9, content: '报告已生成。' };
    const message = { ...final, _display_source_messages: [original, final],
      content_blocks: [{ type: 'file', payload }, { type: 'text', text: final.content }] };
    const source = { ...payload, file_key: 'report.pdf', type: 'file', topic_id: original.topic_id, message_id: 42,
      attachment_index: 1, version: 'a'.repeat(64) };
    const api = {
      openFileAnnotationBinding: vi.fn(async coordinates => {
        if (coordinates.message_id !== 42 || coordinates.attachment_index !== 1) throw new Error('file_source_not_found');
        return { open_ref: 'fob_pdf', source };
      }),
      revokeFileAnnotationBinding: vi.fn(async () => ({})),
      sendFileAnnotations: vi.fn(async () => ({ seq_id: 100 })),
      uploadImage: vi.fn(async file => {
        const file_key = `capture-${crypto.randomUUID()}.jpg`;
        return { file_key, url: `/uploads/images/${file_key}`, size: file.size, mime_type: 'image/jpeg' };
      }),
    };
    await act(async () => root.render(<FileAnnotationFlow message={message} api={api} />));
    await act(async () => container.querySelector('button[title="预览文件"]').click());
    const annotation = container.querySelector('.v3-file-preview-header [aria-label="批注"]');
    expect(annotation).not.toBeNull();
    await act(async () => annotation.click());
    const canvas = container.querySelector('canvas[data-file-annotation-page="2"]');
    canvas.getBoundingClientRect = () => ({ x: 100, y: 100, left: 100, top: 100, right: 900, bottom: 700, width: 800, height: 600 });
    await act(async () => {
      canvas.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 200, clientY: 200 }));
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 500, clientY: 400 }));
      window.dispatchEvent(new PointerEvent('pointerup', { clientX: 500, clientY: 400 }));
    });
    expect(container.querySelector('.file-annotation-popover-error')).toBeNull();
    expect(api.openFileAnnotationBinding).toHaveBeenCalledWith({ topic_id: original.topic_id, message_id: 42, attachment_index: 1 });
    expect(container.querySelector('.file-annotation-popover details')).toBeNull();
    await submitComment('修改 PDF 的这一处');
    expect(api.uploadImage).toHaveBeenCalledTimes(2);
    expect(api.sendFileAnnotations.mock.calls[0][0].file_annotations.source).toEqual(source);
    expect(api.sendFileAnnotations.mock.calls[0][0].file_annotations.annotations[0].target.page).toBe(2);
  });

  it('starts a region annotation from the HTML preview header without reloading the page', async () => {
    await openFile({ name: 'report.html', mime: 'text/html', text: '<h1>报告</h1>' });
    const frame = container.querySelector('iframe[title="HTML Report Preview"]');
    expect(frame).not.toBeNull();
    const annotation = container.querySelector('.v3-file-preview-header [aria-label="批注"]');
    expect(annotation).not.toBeNull();
    await act(async () => annotation.click());
    expect(annotation.getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('iframe[title="HTML Report Preview"]')).toBe(frame);
  });

  it.each([false, true])('captures a chat image whose stored payload omits its name (legacy=%s)', async legacy => {
    const payload = { url: '/uploads/images/generated.png', width: 800, height: 600 };
    const source = { topic_id: 'p2p_7_9', message_id: 42, attachment_index: 0,
      url: payload.url, name: 'generated.png', type: 'image', size: 0, file_key: 'generated.png', mime_type: '', version: 'a'.repeat(64) };
    const api = {
      openFileAnnotationBinding: vi.fn(async () => ({ open_ref: 'fob_image', source })),
      revokeFileAnnotationBinding: vi.fn(async () => ({})),
      sendFileAnnotations: vi.fn(async () => ({ seq_id: 43 })),
      uploadImage: vi.fn(async file => {
        const file_key = `image-${crypto.randomUUID()}.jpg`;
        return { file_key, url: `/uploads/images/${file_key}`, size: file.size, mime_type: 'image/jpeg' };
      }),
    };
    const message = { id: 42, topic_id: 'p2p_7_9', from_uid: 9, created_at: '2026-10-12T00:00:00Z',
      ...(legacy ? { msg_type: 'image', content: JSON.stringify({ type: 'image', payload }) }
        : { content: '', content_blocks: [{ type: 'image', payload }] }) };
    const onDraftSummaryChange = vi.fn();
    await act(async () => root.render(<FileAnnotationFlow message={message} api={api}
      onDraftSummaryChange={onDraftSummaryChange} sendInChat />));
    await act(async () => container.querySelector('button[aria-label="批注图片"]').click());
    const img = container.querySelector('img[data-file-annotation-surface]');
    Object.defineProperties(img, { complete: { configurable: true, value: true },
      naturalWidth: { configurable: true, value: 800 }, naturalHeight: { configurable: true, value: 600 } });
    img.getBoundingClientRect = () => ({ x: 100, y: 100, left: 100, top: 100, right: 900, bottom: 700, width: 800, height: 600 });
    expect(button('框选区域').getAttribute('aria-pressed')).toBe('true');
    await act(async () => {
      img.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 200, clientY: 200 }));
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 500, clientY: 400 }));
      window.dispatchEvent(new PointerEvent('pointerup', { clientX: 500, clientY: 400 }));
    });
    expect(container.querySelector('.file-annotation-popover-error')).toBeNull();
    expect(container.querySelector('.file-annotation-popover details')).toBeNull();
    await act(async () => typeComment('Change this part of the image'));
    await act(async () => button('添加批注').click());
    expect(onDraftSummaryChange).toHaveBeenLastCalledWith(expect.objectContaining({
      entries: [expect.objectContaining({ body: 'Change this part of the image', thumbnail: expect.stringContaining('data:image/jpeg') })],
    }));
    expect(button('框选区域').getAttribute('aria-pressed')).toBe('false');
    expect(container.querySelector('.file-annotation-drafts')).toBeNull();
    expect(container.querySelector('.file-annotation-clear')).toBeNull();
    const marker = container.querySelector('.file-annotation-saved-region');
    expect(marker).not.toBeNull();
    const summary = onDraftSummaryChange.mock.lastCall[0];
    await act(async () => summary.onEdit(summary.entries[0].id));
    expect(container.querySelector('textarea').value).toBe('Change this part of the image');
    await act(async () => typeComment('Updated image comment'));
    await act(async () => button('保存批注').click());
    expect(onDraftSummaryChange).toHaveBeenLastCalledWith(expect.objectContaining({
      entries: [expect.objectContaining({ body: 'Updated image comment' })],
    }));
    await act(async () => button('框选区域').click());
    await act(async () => {
      img.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 600, clientY: 200 }));
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 700, clientY: 300 }));
      window.dispatchEvent(new PointerEvent('pointerup', { clientX: 700, clientY: 300 }));
    });
    await act(async () => typeComment('Second comment'));
    await act(async () => button('添加批注').click());
    const twoCards = onDraftSummaryChange.mock.lastCall[0];
    expect(twoCards.entries.map(entry => entry.body)).toEqual(['Updated image comment', 'Second comment']);
    await act(async () => twoCards.onRemove(twoCards.entries[1].id));
    expect(container.querySelectorAll('.file-annotation-saved-region')).toHaveLength(1);
    expect(container.querySelector('.file-annotation-send-bar')).toBeNull();
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    await act(async () => root.render(<FileAnnotationFlow message={message} api={api}
      onDraftSummaryChange={onDraftSummaryChange} sendInChat />));
    expect(container.querySelector('.file-annotation-send-bar').textContent).toContain('发送 1 条批注');
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    await act(async () => root.render(<FileAnnotationFlow message={message} api={api}
      onDraftSummaryChange={onDraftSummaryChange} sendInChat />));
    const ready = onDraftSummaryChange.mock.lastCall[0];
    expect(ready.canSend).toBe(true);
    api.openFileAnnotationBinding.mockResolvedValueOnce({ open_ref: 'fob_image_refreshed', source });
    api.sendFileAnnotations.mockRejectedValueOnce(Object.assign(new Error('绑定无效'), {
      data: { code: 'file_open_binding_invalid' },
    }));
    await act(async () => { await ready.onSend(); });
    expect(onDraftSummaryChange).toHaveBeenLastCalledWith(null);
    expect(api.revokeFileAnnotationBinding).toHaveBeenCalledWith('fob_image');
    expect(api.openFileAnnotationBinding).toHaveBeenCalledTimes(2);
    expect(api.sendFileAnnotations.mock.calls[0][0].file_annotations.source).toEqual(source);
    expect(api.sendFileAnnotations.mock.calls[0][0].file_annotations.annotations[0].body).toBe('Updated image comment');
    expect(api.sendFileAnnotations.mock.calls[1][0].client_msg_id).toBe(api.sendFileAnnotations.mock.calls[0][0].client_msg_id);
    expect(api.sendFileAnnotations.mock.calls[1][0]).toEqual({
      ...api.sendFileAnnotations.mock.calls[0][0], open_ref: 'fob_image_refreshed',
    });
    expect(api.uploadImage).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])('sends a chat-opened source file without an inner payload type (legacy=%s)', async legacy => {
    const text = '你好😀 world\nsecond line';
    const { api, source } = await openFile({ name: 'note.ts', mime: 'text/plain', text, legacy });
    await act(async () => button('文本选区').click());
    const pre = container.querySelector('[data-file-annotation-text]');
    expect(pre.textContent).toBe(text);
    const range = document.createRange();
    range.setStart(pre.firstChild, 0); range.setEnd(pre.firstChild, 4);
    vi.spyOn(window, 'getSelection').mockReturnValue({ rangeCount: 1, getRangeAt: () => range });
    await act(async () => pre.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })));
    await submitComment('Change this greeting');
    expect(api.revokeFileAnnotationBinding).not.toHaveBeenCalled();
    expect(api.sendFileAnnotations).toHaveBeenCalledTimes(1);
    expect(api.sendFileAnnotations.mock.calls[0][0]).toMatchObject({
      file_annotations: { source, annotations: [{ kind: 'text', body: 'Change this greeting',
        target: { start: 0, end: 4, quote: '你好😀' } }] },
    });
    expect(api.uploadImage).toHaveBeenCalledTimes(2);
    expect(api.sendFileAnnotations.mock.calls[0][0].content_blocks.filter(block => block.type === 'image')).toHaveLength(2);
  });

  it('shows and sends a cell-range comment from the real CSV preview', async () => {
    const { api, source } = await openFile({ name: 'table.csv', mime: 'text/csv', text: 'name,value\nA,1\nB,2' });
    await act(async () => button('表格选区').click());
    const first = container.querySelector('[data-file-annotation-row="2"][data-file-annotation-column="1"]');
    const last = container.querySelector('[data-file-annotation-row="3"][data-file-annotation-column="2"]');
    expect(first).not.toBeNull();
    expect(last).not.toBeNull();
    await act(async () => {
      first.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 100, clientY: 100 }));
      last.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 200, clientY: 200 }));
    });
    await submitComment('Recheck these rows');
    expect(api.sendFileAnnotations).toHaveBeenCalledTimes(1);
    expect(api.sendFileAnnotations.mock.calls[0][0]).toMatchObject({
      file_annotations: { source, annotations: [{ kind: 'cells', body: 'Recheck these rows',
        target: { sheet: 'CSV', row_start: 2, row_end: 3, column_start: 1, column_end: 2 } }] },
    });
    expect(api.uploadImage).toHaveBeenCalledTimes(2);
    expect(api.sendFileAnnotations.mock.calls[0][0].content_blocks.filter(block => block.type === 'image')).toHaveLength(2);
  });
});
