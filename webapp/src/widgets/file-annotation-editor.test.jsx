import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import FileAnnotationEditor from './file-annotation-editor';
import { setToken } from '../auth-session';
import { captureFilePreviewDOM } from '../utils/file-preview-dom-screenshots';

vi.mock('../utils/file-preview-dom-screenshots', () => ({
  captureFilePreviewDOM: vi.fn(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 800; canvas.height = 600;
    return { canvas, box: { x: 100, y: 100, width: 800, height: 600 },
      selected: { x: 200, y: 150, width: 100, height: 40 } };
  }),
}));

const SOURCE = { topic_id: 'p2p_7_9', message_id: 123, attachment_index: 0 };
const BOUND_SOURCE = {
  topic_id: 'p2p_7_9', message_id: 123, attachment_index: 0,
  name: 'image.png', url: '/uploads/images/key.png', file_key: 'key.png',
  mime_type: 'image/png', type: 'image', size: 123, version: 'a'.repeat(64),
};
const FILE = { name: 'image.png', url: '/uploads/images/key.png', file_key: 'key.png', mime_type: 'image/png', type: 'image', size: 123 };

const JPEG = (() => {
  const raw = new Uint8Array([0xFF, 0xD8, 0xFF, 0xC0, 0x00, 0x11, 0x08,
    0x02, 0x58, 0x03, 0x20, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xFF, 0xD9]);
  let binary = '';
  raw.forEach((byte) => { binary += String.fromCharCode(byte); });
  return `data:image/jpeg;base64,${btoa(binary)}`;
})();

function makeApi(overrides = {}) {
  return {
    openFileAnnotationBinding: vi.fn(async () => ({ open_ref: 'fob_1', source: BOUND_SOURCE })),
    sendFileAnnotations: vi.fn(async () => ({ seq_id: 7 })),
    revokeFileAnnotationBinding: vi.fn(async () => ({})),
    uploadImage: vi.fn(async (file) => {
      const key = `20261009_${globalThis.crypto.randomUUID().replace(/-/g, '')}.jpg`;
      return { file_key: key, url: `/uploads/images/${key}`, size: file.size, mime_type: 'image/jpeg' };
    }),
    ...overrides,
  };
}

describe('FileAnnotationEditor', () => {
  let container;
  let root;
  let contentRef;

  function mount({ kind = 'image', onDraftSummaryChange, api = makeApi(), onSent = vi.fn(), onModeChange = vi.fn(), file = FILE, source = SOURCE } = {}) {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    contentRef = { current: null };
    act(() => {
      root.render(
        <FileAnnotationEditor file={file} kind={kind} contentRef={contentRef} source={source}
          onSent={onSent} api={api} onModeChange={onModeChange} onDraftSummaryChange={onDraftSummaryChange} />,
      );
    });
    return { api, onSent, onModeChange };
  }

  function mountSurface(html, kind = 'image') {
    const wrapper = document.createElement('div');
    wrapper.innerHTML = html;
    contentRef.current = wrapper;
    container.appendChild(wrapper);
    // jsdom lacks layout: give every surface a stable content box.
    wrapper.querySelectorAll('[data-file-annotation-surface]').forEach((node) => {
      node.getBoundingClientRect = () => ({ left: 100, top: 100, right: 900, bottom: 700, width: 800, height: 600, x: 100, y: 100 });
    });
    return wrapper;
  }

  function imageSurface() {
    const wrapper = mountSurface('<div><img data-file-annotation-surface src="x.png" /></div>');
    const img = wrapper.querySelector('img');
    Object.defineProperty(img, 'naturalWidth', { configurable: true, value: 800 });
    Object.defineProperty(img, 'naturalHeight', { configurable: true, value: 600 });
    Object.defineProperty(img, 'complete', { configurable: true, value: true });
    return img;
  }

  function videoSurface(time = 12.5) {
    const wrapper = mountSurface('<div><video data-file-annotation-surface="video"></video><button data-transport>播放</button></div>', 'video');
    const video = wrapper.querySelector('video');
    Object.defineProperties(video, {
      videoWidth: { configurable: true, value: 800 }, videoHeight: { configurable: true, value: 600 },
      readyState: { configurable: true, value: 2 }, seeking: { configurable: true, writable: true, value: false },
    });
    video.currentTime = time; video.pause = vi.fn();
    return { wrapper, video };
  }

  function typeInto(element, text) {
    expect(element).not.toBeNull();
    // React 18 tracks the DOM value; use the native setter then input.
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(element, text);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function button(text) {
    return [...container.querySelectorAll('button')].find((item) => item.textContent.includes(text));
  }

  function failScreenshotEncoding() {
    const create = document.createElement.getMockImplementation();
    document.createElement.mockImplementation(tag => {
      const node = create(tag);
      if (tag === 'canvas') node.toDataURL = () => 'data:,';
      return node;
    });
  }

  async function startRegion() {
    // The editor refuses a new selection while a draft is queued: leave the
    // mode and re-enter it, exactly as a user would.
    if (container.querySelector('.file-annotation-mode.is-active')) {
      await act(async () => button('框选区域').click());
    }
    await act(async () => button('框选区域').click());
  }

  function dragRegion(from = [150, 150], to = [300, 280]) {
    const img = contentRef.current.querySelector('[data-file-annotation-surface]');
    act(() => {
      img.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: from[0], clientY: from[1] }));
    });
    act(() => {
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: to[0], clientY: to[1] }));
    });
    act(() => {
      window.dispatchEvent(new PointerEvent('pointerup', { clientX: to[0], clientY: to[1] }));
    });
  }

  beforeEach(() => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal('document', Object.assign(document, {
      createElement: document.createElement.bind(document),
    }));
    // Bounded canvas capture without a real 2D context.
    const original = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tag) => {
      if (tag !== 'canvas') return original(tag);
      return {
        width: 1, height: 1,
        getContext: () => ({ drawImage: vi.fn(), strokeRect: vi.fn(), strokeStyle: '', lineWidth: 0 }),
        toDataURL: () => JPEG,
      };
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    act(() => root?.unmount());
    container?.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('exposes region + whole modes for an image and reports mode changes', async () => {
    const { onModeChange } = mount({ kind: 'image' });
    expect(container.querySelector('.file-annotation-mode').textContent).toBe('框选区域');
    await act(async () => button('框选区域').click());
    expect(button('框选区域').getAttribute('aria-pressed')).toBe('true');
    expect(onModeChange).toHaveBeenLastCalledWith(true);
    await act(async () => button('框选区域').click());
    expect(onModeChange).toHaveBeenLastCalledWith(false);
  });

  it('publishes one message after both selections have their own screenshot pair', async () => {
    const api = makeApi();
    const onSent = vi.fn();
    mount({ kind: 'image', api, onSent });
    imageSurface();
    await act(async () => button('框选区域').click());
    dragRegion();
    await act(async () => { await Promise.resolve(); });
    expect(api.openFileAnnotationBinding).toHaveBeenCalledTimes(1);
    await act(async () => { typeInto(container.querySelector('textarea'), '第一条'); });
    await act(async () => button('添加批注').click());
    expect(container.querySelector('.file-annotation-draft').textContent).toContain('第一条');

    await startRegion();
    dragRegion([400, 400], [520, 500]);
    await act(async () => { await Promise.resolve(); });
    await act(async () => { typeInto(container.querySelector('textarea'), '第二条'); });
    await act(async () => button('添加批注').click());
    expect(container.querySelectorAll('.file-annotation-draft')).toHaveLength(2);

    await act(async () => button('发送 2 条批注').click());
    await act(async () => { await Promise.resolve(); });
    expect(api.sendFileAnnotations).toHaveBeenCalledTimes(1);
    const { file_annotations: doc, content_blocks: blocks } = api.sendFileAnnotations.mock.calls[0][0];
    expect(doc.annotations.map(row => row.body)).toEqual(['第一条', '第二条']);
    expect(blocks.map(({ payload }) => [payload.annotation_id, payload.screenshot_role])).toEqual(
      doc.annotations.flatMap(row => [[row.id, 'full'], [row.id, 'crop']]));
    expect(new Set(blocks.map(block => block.payload.file_key)).size).toBe(4);
    expect(api.uploadImage).toHaveBeenCalledTimes(4);
    expect(container.querySelectorAll('.file-annotation-draft')).toHaveLength(0);
    expect(onSent).toHaveBeenCalledTimes(1);
    expect(onSent).toHaveBeenCalledWith({ seq_id: 7 }, 'p2p_7_9', true);
  });

  async function stageRegions(count, comment = i => '建议 ' + i) {
    imageSurface();
    for (let i = 1; i <= count; i++) {
      await startRegion();
      dragRegion();
      await act(async () => { await Promise.resolve(); });
      await act(async () => typeInto(container.querySelector('textarea'), comment(i)));
      await act(async () => button('添加批注').click());
    }
  }

  const limited = () => Object.assign(new Error('操作太频繁，请稍后再试'), {
    status: 429, data: { retry_after_seconds: 2 },
  });

  it('keeps an oversized batch intact without uploading or silently splitting it', async () => {
    let summary;
    const { api } = mount({ onDraftSummaryChange: value => { summary = value; } });
    await stageRegions(3, i => i + '注'.repeat(1900));
    await act(async () => summary.onSend());
    expect(summary.entries).toHaveLength(3);
    expect(summary.error).toContain('16 KiB');
    expect(api.uploadImage).not.toHaveBeenCalled();
    expect(api.sendFileAnnotations).not.toHaveBeenCalled();
  });

  it('finishes eight annotations in one click with the 10-image burst and one refill every two seconds', async () => {
    let summary;
    const { api, onSent } = mount({ onDraftSummaryChange: value => { summary = value; } });
    await stageRegions(8);
    vi.useFakeTimers();
    const start = Date.now();
    const upload = api.uploadImage.getMockImplementation();
    const receipts = [];
    api.uploadImage.mockImplementation(async file => {
      if (receipts.length >= 10 + Math.floor((Date.now() - start) / 2000)) throw limited();
      const result = await upload(file);
      receipts.push(result.file_key);
      return result;
    });
    await act(async () => button('发送 8 条批注').click());
    expect(summary.entries.map(item => item.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(api.sendFileAnnotations).not.toHaveBeenCalled();
    expect(onSent).not.toHaveBeenCalled();
    expect(summary.sending).toBe(true);
    expect(summary.error).toBe('');
    expect(summary.progress).toContain('6/8');
    await act(async () => { await vi.advanceTimersByTimeAsync(1999); });
    expect(api.uploadImage).toHaveBeenCalledTimes(11);
    await act(async () => { await vi.advanceTimersByTimeAsync(10001); });
    expect(summary).toBeNull();
    expect(api.uploadImage).toHaveBeenCalledTimes(17);
    expect(api.uploadImage.mock.calls[10][0]).toBe(api.uploadImage.mock.calls[11][0]);
    expect(api.sendFileAnnotations).toHaveBeenCalledTimes(1);
    const request = api.sendFileAnnotations.mock.calls[0][0];
    expect(request.file_annotations.annotations.map(item => item.body))
      .toEqual(Array.from({ length: 8 }, (_, index) => '建议 ' + (index + 1)));
    expect(request.content_blocks.map(block => block.payload.file_key)).toEqual(receipts);
    expect(onSent).toHaveBeenCalledTimes(1);
  });

  it('reuses the full image if the crop exhausts retries and the user resumes later', async () => {
    const { api } = mount();
    await stageRegions(1);
    vi.useFakeTimers();
    const upload = api.uploadImage.getMockImplementation();
    api.uploadImage.mockImplementationOnce(upload).mockRejectedValue(limited());
    await act(async () => button('发送 1 条批注').click());
    await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
    expect(api.uploadImage).toHaveBeenCalledTimes(5);
    expect(api.sendFileAnnotations).not.toHaveBeenCalled();
    expect(container.querySelector('.file-annotation-draft').textContent).toContain('建议 1');
    api.uploadImage.mockImplementation(upload);
    await act(async () => button('发送 1 条批注').click());
    expect(api.uploadImage).toHaveBeenCalledTimes(6);
    expect(api.sendFileAnnotations).toHaveBeenCalledTimes(1);
    expect(api.sendFileAnnotations.mock.calls[0][0].content_blocks[0].payload.file_key)
      .toBe((await api.uploadImage.mock.results[0].value).file_key);
  });

  it.each(['close', 'account switch'])('does not start a delayed upload after %s', async action => {
    const { api } = mount();
    await stageRegions(1);
    vi.useFakeTimers();
    api.uploadImage.mockRejectedValueOnce(limited());
    await act(async () => button('发送 1 条批注').click());
    if (action === 'close') await act(async () => root.render(null));
    else setToken('another-session');
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    if (action !== 'close') setToken('');
    expect(api.uploadImage).toHaveBeenCalledTimes(1);
    expect(api.sendFileAnnotations).not.toHaveBeenCalled();
  });

  it('retries a refused message with the original ID and the same two screenshot receipts', async () => {
    const { api } = mount();
    await stageRegions(1);
    vi.useFakeTimers();
    api.sendFileAnnotations.mockRejectedValueOnce(limited());
    await act(async () => button('发送 1 条批注').click());
    expect(api.sendFileAnnotations).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(api.sendFileAnnotations).toHaveBeenCalledTimes(2);
    expect(api.sendFileAnnotations.mock.calls[1][0]).toEqual(api.sendFileAnnotations.mock.calls[0][0]);
    expect(api.uploadImage).toHaveBeenCalledTimes(2);
    expect(container.querySelector('.file-annotation-draft')).toBeNull();
  });

  it('attaches the common note once and retries the unchanged batch with the same id', async () => {
    let summary;
    const { api } = mount({ onDraftSummaryChange: value => { summary = value; } });
    imageSurface();
    for (const text of ['第一条', '第二条']) {
      await startRegion();
      dragRegion();
      await act(async () => { await Promise.resolve(); });
      await act(async () => typeInto(container.querySelector('textarea'), text));
      await act(async () => button('添加批注').click());
    }
    await act(async () => summary.setSupplement('只作预览'));
    api.sendFileAnnotations.mockRejectedValueOnce(new Error('503'));
    await act(async () => summary.onSend());
    expect(summary.supplement).toBe('只作预览');
    expect(summary.entries).toHaveLength(2);
    await act(async () => summary.onSend());
    const sent = api.sendFileAnnotations.mock.calls.map(([request]) => request);
    expect(sent).toHaveLength(2);
    expect(sent[0].file_annotations.annotations.map(row => row.body)).toEqual(['第一条', '第二条']);
    expect(sent[0].file_annotations.supplement).toBe('只作预览');
    expect(sent[1]).toEqual(sent[0]);
    expect(api.uploadImage).toHaveBeenCalledTimes(4);
    expect(summary).toBeNull();
  });

  it('keeps the whole batch after a late upload failure and retries only the missing image', async () => {
    const api = makeApi();
    const upload = api.uploadImage.getMockImplementation();
    api.uploadImage.mockImplementationOnce(upload).mockImplementationOnce(upload)
      .mockImplementationOnce(upload).mockRejectedValueOnce(new Error('网络故障'));
    mount({ kind: 'image', api });
    imageSurface();
    await act(async () => button('框选区域').click());
    dragRegion();
    await act(async () => { await Promise.resolve(); });
    await act(async () => { typeInto(container.querySelector('textarea'), 'A'); });
    await act(async () => button('添加批注').click());
    await startRegion();
    dragRegion([400, 400], [520, 500]);
    await act(async () => { await Promise.resolve(); });
    await act(async () => { typeInto(container.querySelector('textarea'), 'B'); });
    await act(async () => button('添加批注').click());

    await act(async () => button('发送 2 条批注').click());
    await act(async () => { await Promise.resolve(); });
    const remaining = container.querySelectorAll('.file-annotation-draft');
    expect(remaining).toHaveLength(2);
    expect(api.sendFileAnnotations).not.toHaveBeenCalled();
    expect(container.querySelector('.file-annotation-hint.is-error')).not.toBeNull();

    await act(async () => button('发送 2 条批注').click());
    await act(async () => { await Promise.resolve(); });
    expect(api.uploadImage).toHaveBeenCalledTimes(5);
    expect(api.sendFileAnnotations).toHaveBeenCalledTimes(1);
    expect(api.sendFileAnnotations.mock.calls[0][0].file_annotations.annotations.map(a => a.body)).toEqual(['A', 'B']);
    expect(container.querySelectorAll('.file-annotation-draft')).toHaveLength(0);
  });

  it('hides an open comment while redrawing and recalls it on pointer cancellation', async () => {
    mount({ kind: 'image' });
    const image = imageSurface();
    await act(async () => button('框选区域').click());
    dragRegion();
    await act(async () => typeInto(container.querySelector('textarea'), '保留这条文字'));
    await act(async () => image.dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true, pointerId: 12, clientX: 400, clientY: 350,
    })));
    expect(container.querySelector('textarea')).toBeNull();
    await act(async () => window.dispatchEvent(new PointerEvent('pointermove', {
      pointerId: 12, clientX: 500, clientY: 460,
    })));
    expect(container.querySelector('textarea')).toBeNull();
    await act(async () => window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 12 })));
    expect(container.querySelector('textarea').value).toBe('保留这条文字');
  });

  it('keeps the captured pair on an earlier draft when the later draft is text-only', async () => {
    const api = makeApi();
    mount({ api }); imageSurface();
    await act(async () => button('框选区域').click());
    dragRegion(); await act(async () => { await Promise.resolve(); });
    await act(async () => typeInto(container.querySelector('textarea'), '带截图'));
    await act(async () => button('添加批注').click());
    failScreenshotEncoding();
    dragRegion([400, 400], [520, 500]); await act(async () => { await Promise.resolve(); });
    await act(async () => button('仅发送文字与定位').click());
    await act(async () => typeInto(container.querySelector('textarea'), '仅文字'));
    await act(async () => button('添加批注').click());
    await act(async () => button('发送 2 条批注').click());
    expect(api.sendFileAnnotations).toHaveBeenCalledTimes(1);
    const { file_annotations: doc, content_blocks: images } = api.sendFileAnnotations.mock.calls[0][0];
    expect(doc.annotations.map(row => row.body)).toEqual(['带截图', '仅文字']);
    expect(images.map(block => block.payload.annotation_id)).toEqual([doc.annotations[0].id, doc.annotations[0].id]);
    expect(api.uploadImage).toHaveBeenCalledTimes(2);
  });

  it('preserves a failed draft client id and uploads after another draft is added', async () => {
    const api = makeApi(); api.sendFileAnnotations.mockRejectedValueOnce(new Error('response lost'));
    mount({ api }); imageSurface();
    await act(async () => button('框选区域').click());
    dragRegion(); await act(async () => { await Promise.resolve(); });
    await act(async () => typeInto(container.querySelector('textarea'), '先前草稿'));
    await act(async () => button('添加批注').click());
    await act(async () => button('发送 1 条批注').click());
    const original = api.sendFileAnnotations.mock.calls[0][0];
    dragRegion([400, 400], [520, 500]); await act(async () => { await Promise.resolve(); });
    await act(async () => typeInto(container.querySelector('textarea'), '新增草稿'));
    await act(async () => button('添加批注').click());
    await act(async () => button('重试上次 1 条批注').click());
    const retried = api.sendFileAnnotations.mock.calls[1][0];
    expect(retried.client_msg_id).toBe(original.client_msg_id);
    expect(retried.content_blocks).toEqual(original.content_blocks);
    expect(container.querySelectorAll('.file-annotation-draft')).toHaveLength(1);
    expect(container.querySelector('.file-annotation-draft').textContent).toContain('新增草稿');
    await act(async () => button('发送 1 条批注').click());
    expect(api.uploadImage).toHaveBeenCalledTimes(4);
  });

  it.each(['expired again', 'source changed'])('keeps the draft when refreshing an expired binding fails (%s)', async outcome => {
    const invalid = Object.assign(new Error('绑定无效'), { data: { code: 'file_open_binding_invalid' } });
    const api = makeApi();
    api.sendFileAnnotations.mockRejectedValueOnce(invalid);
    if (outcome === 'expired again') api.sendFileAnnotations.mockRejectedValueOnce(invalid);
    mount({ api }); imageSurface();
    await act(async () => button('框选区域').click());
    dragRegion(); await act(async () => { await Promise.resolve(); });
    await act(async () => typeInto(container.querySelector('textarea'), '保留草稿'));
    await act(async () => button('添加批注').click());
    api.openFileAnnotationBinding.mockResolvedValueOnce({
      open_ref: 'fob_refreshed',
      source: outcome === 'source changed' ? { ...BOUND_SOURCE, version: 'b'.repeat(64) } : BOUND_SOURCE,
    });
    await act(async () => button('发送 1 条批注').click());
    expect(api.sendFileAnnotations).toHaveBeenCalledTimes(outcome === 'expired again' ? 2 : 1);
    expect(api.uploadImage).toHaveBeenCalledTimes(2);
    expect(container.querySelector('.file-annotation-drafts').textContent).toContain('保留草稿');
    expect(container.querySelector('[role="alert"]').textContent)
      .toContain(outcome === 'expired again' ? '未发送的批注已保留' : '文件来源已变化');
  });

  it.each(['success', 'failure'])('preserves drafts added while a send is pending (%s)', async (outcome) => {
    let resolveSend, rejectSend;
    const api = makeApi({ sendFileAnnotations: vi.fn(() => new Promise((resolve, reject) => {
      resolveSend = resolve; rejectSend = reject;
    })) });
    mount({ api }); imageSurface();
    await act(async () => button('框选区域').click());
    dragRegion(); await act(async () => { await Promise.resolve(); });
    await act(async () => typeInto(container.querySelector('textarea'), 'Sending draft'));
    await act(async () => button('添加批注').click());
    await act(async () => button('发送 1 条批注').click());
    const sent = api.sendFileAnnotations.mock.calls[0][0];

    dragRegion([400, 400], [520, 500]); await act(async () => { await Promise.resolve(); });
    await act(async () => typeInto(container.querySelector('textarea'), 'Added during send'));
    await act(async () => button('添加批注').click());
    expect(container.querySelectorAll('.file-annotation-draft')).toHaveLength(2);
    await act(async () => {
      if (outcome === 'success') resolveSend({ seq_id: 7 });
      else rejectSend(new Error('response lost'));
    });
    expect(container.querySelectorAll('.file-annotation-draft')).toHaveLength(outcome === 'success' ? 1 : 2);
    expect(container.querySelector('.file-annotation-drafts').textContent).toContain('Added during send');
    expect(api.sendFileAnnotations).toHaveBeenCalledTimes(1);

    api.sendFileAnnotations.mockResolvedValue({ seq_id: 8 });
    await act(async () => button(outcome === 'success' ? '发送 1 条批注' : '重试上次 1 条批注').click());
    if (outcome === 'failure') {
      const retried = api.sendFileAnnotations.mock.calls[1][0];
      expect(retried.client_msg_id).toBe(sent.client_msg_id);
      expect(retried.content_blocks).toEqual(sent.content_blocks);
      await act(async () => button('发送 1 条批注').click());
    }
    expect(api.sendFileAnnotations.mock.calls.at(-1)[0].file_annotations.annotations[0].body).toBe('Added during send');
    expect(api.uploadImage).toHaveBeenCalledTimes(4);
    expect(container.querySelectorAll('.file-annotation-draft')).toHaveLength(0);
  });

  it.each(['success', 'failure'])('preserves an unstaged selection, comment and screenshots across send completion (%s)', async (outcome) => {
    let resolveSend, rejectSend;
    const api = makeApi({ sendFileAnnotations: vi.fn(() => new Promise((resolve, reject) => {
      resolveSend = resolve; rejectSend = reject;
    })) });
    mount({ api }); imageSurface();
    await act(async () => button('框选区域').click());
    dragRegion(); await act(async () => { await Promise.resolve(); });
    await act(async () => typeInto(container.querySelector('textarea'), 'Sending draft'));
    await act(async () => button('添加批注').click());
    await act(async () => button('发送 1 条批注').click());

    dragRegion([400, 400], [520, 500]); await act(async () => { await Promise.resolve(); });
    await act(async () => typeInto(container.querySelector('textarea'), 'Still writing'));
    expect(button('添加批注').disabled).toBe(false);
    await act(async () => {
      if (outcome === 'success') resolveSend({ seq_id: 7 });
      else rejectSend(new Error('response lost'));
    });
    expect(container.querySelector('textarea')?.value).toBe('Still writing');
    expect(button('添加批注').disabled).toBe(false);
    expect(api.sendFileAnnotations).toHaveBeenCalledTimes(1);
    await act(async () => button('添加批注').click());
    expect(container.querySelector('.file-annotation-drafts').textContent).toContain('Still writing');
  });

  it('does not restore a canceled selection after a late binding response', async () => {
    let resolve;
    const api = makeApi({ openFileAnnotationBinding: vi.fn(() => new Promise(callback => { resolve = callback; })) });
    mount({ api }); imageSurface();
    await act(async () => button('框选区域').click());
    dragRegion(); await act(async () => { await Promise.resolve(); });
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await act(async () => { resolve({ open_ref: 'fob_late', source: BOUND_SOURCE }); await Promise.resolve(); });
    expect(container.querySelector('.file-annotation-current')).toBeNull();
    // The loading popover is now visible immediately. Escape cancels its
    // selection; a second Escape exits selection mode.
    expect(container.querySelector('.file-annotation-mode.is-active')).not.toBeNull();
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(container.querySelector('.file-annotation-mode.is-active')).toBeNull();
  });

  it('sends text-only explicitly when image screenshot capture fails', async () => {
    const api = makeApi();
    mount({ kind: 'image', api });
    imageSurface();
    failScreenshotEncoding();
    await act(async () => button('框选区域').click());
    dragRegion();
    await act(async () => { await Promise.resolve(); });
    expect(container.querySelector('.file-annotation-popover details')).toBeNull();
    expect(container.querySelector('.file-annotation-popover-target')).toBeNull();
    const input = container.querySelector('textarea');
    await act(async () => typeInto(input, '字'.repeat(1800)));
    expect(container.querySelector('.file-annotation-countdown').textContent).toContain('1800 / 2000');
    expect(button('添加批注').disabled).toBe(true);
    await act(async () => button('仅发送文字与定位').click());
    await act(async () => typeInto(input, '仅文字'));
    expect(container.querySelector('.file-annotation-countdown')).toBeNull();
    await act(async () => button('添加批注').click());
    expect(container.querySelectorAll('.file-annotation-draft')).toHaveLength(1);
    expect(container.querySelector('.file-annotation-draft-thumbnail')).toBeNull();
    await act(async () => button('发送 1 条批注').click());
    await act(async () => { await Promise.resolve(); });
    const payload = api.sendFileAnnotations.mock.calls[0][0];
    expect(payload.content_blocks).toBeUndefined();
    expect(api.uploadImage).not.toHaveBeenCalled();
    expect(payload.file_annotations.annotations[0].body).toBe('仅文字');
  });

  it('rejects a binding whose canonical source no longer matches the shown file', async () => {
    const api = makeApi({
      openFileAnnotationBinding: vi.fn(async () => ({
        open_ref: 'fob_1', source: { ...BOUND_SOURCE, file_key: 'other.png' },
      })),
    });
    mount({ kind: 'image', api });
    imageSurface();
    await act(async () => button('框选区域').click());
    dragRegion();
    await act(async () => { await Promise.resolve(); });
    expect(api.revokeFileAnnotationBinding).toHaveBeenCalledWith('fob_1');
    expect(button('仅发送文字与定位')).toBeUndefined();
    expect(container.querySelector('.file-annotation-popover-error')?.textContent).toContain('文件来源验证失败');
    expect(container.querySelector('.file-annotation-popover-error')?.textContent).toContain('来源已变化');
  });

  it('revokes the binding on unmount and on source change', async () => {
    const api = makeApi();
    mount({ kind: 'image', api });
    imageSurface();
    await act(async () => button('框选区域').click());
    dragRegion();
    await act(async () => { await Promise.resolve(); });
    expect(api.revokeFileAnnotationBinding).not.toHaveBeenCalled();
    await act(async () => root.unmount());
    expect(api.revokeFileAnnotationBinding).toHaveBeenCalledWith('fob_1');
  });

  it('revokes a late binding that resolves after unmount', async () => {
    let resolveBinding;
    const api = makeApi({
      openFileAnnotationBinding: vi.fn(() => new Promise((resolve) => { resolveBinding = resolve; })),
    });
    mount({ kind: 'image', api });
    imageSurface();
    await act(async () => button('框选区域').click());
    dragRegion();
    await act(async () => { await Promise.resolve(); });
    await act(async () => root.unmount());
    await act(async () => {
      resolveBinding({ open_ref: 'fob_late', source: BOUND_SOURCE });
      await Promise.resolve();
    });
    expect(api.revokeFileAnnotationBinding).toHaveBeenCalledWith('fob_late');
  });

  it('invalidates an in-flight capture when the page/zoom/seek epoch changes', async () => {
    let resolveCapture;
    mount({ kind: 'image' });
    imageSurface();
    await act(async () => button('框选区域').click());
    dragRegion();
    await act(async () => { await Promise.resolve(); });
    // A resize between selection and body typing must clear the pending target.
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth + 100 });
    await act(async () => { window.dispatchEvent(new Event('resize')); });
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
    expect(container.querySelector('textarea')).toBeNull();
    expect(container.querySelector('.file-annotation-hint')?.textContent).toContain('请重新框选');
    resolveCapture?.(null);
  });

  it('Esc cancels the pending selection without closing the panel and exits mode', async () => {
    mount({ kind: 'image' });
    imageSurface();
    await act(async () => button('框选区域').click());
    dragRegion();
    await act(async () => { await Promise.resolve(); });
    expect(container.querySelector('textarea')).not.toBeNull();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('textarea')).toBeNull();
    expect(container.querySelector('.file-annotation-editor')).not.toBeNull();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('.file-annotation-mode.is-active')).toBeNull();
  });

  it('supports text selection targeting the original pre with UTF-16 offsets', async () => {
    const api = makeApi();
    mount({ kind: 'text', api });
    const wrapper = mountSurface('<pre data-file-annotation-text data-file-annotation-surface>你好😀世界\n第二行</pre>', 'text');
    const pre = wrapper.querySelector('pre');
    const text = pre.firstChild;
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 4); // "你好😀世" = 4 UTF-16 code units
    const selection = { rangeCount: 1, getRangeAt: () => range, isCollapsed: false };
    vi.spyOn(window, 'getSelection').mockReturnValue(selection);
    await act(async () => button('文本选区').click());
    await act(async () => {
      pre.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      await Promise.resolve();
    });
    expect(container.querySelector('textarea')).not.toBeNull();
    await act(async () => { typeInto(container.querySelector('textarea'), '改一下'); });
    await act(async () => button('添加批注').click());
    await act(async () => button('发送 1 条批注').click());
    await act(async () => { await Promise.resolve(); });
    const payload = api.sendFileAnnotations.mock.calls[0][0];
    // 4 UTF-16 code units = 你(1) 好(1) 😀(2)
    expect(payload.file_annotations.annotations[0].target).toMatchObject({ start: 0, end: 4, quote: '你好😀' });
    expect(payload.content_blocks.filter(block => block.type === 'image')).toHaveLength(2);
    expect(api.uploadImage).toHaveBeenCalledTimes(2);
  });

  it('supports cells targeting with one-based row/column and sheet name', async () => {
    const captureDOM = captureFilePreviewDOM.getMockImplementation();
    captureFilePreviewDOM.mockImplementationOnce(async (...args) => {
      expect(container.querySelector('.file-annotation-current textarea')).not.toBeNull();
      return captureDOM(...args);
    });
    const api = makeApi();
    mount({ kind: 'cells', api });
    const wrapper = mountSurface('<div data-file-annotation-sheet="Sheet1"><table data-file-annotation-surface="cells"><tbody><tr><td data-file-annotation-row="1" data-file-annotation-column="2">B1</td></tr></tbody></table></div>', 'cells');
    const cell = wrapper.querySelector('td');
    await act(async () => button('表格选区').click());
    await act(async () => {
      cell.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 150, clientY: 150 }));
      cell.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 150, clientY: 150 }));
      await Promise.resolve();
    });
    await act(async () => { typeInto(container.querySelector('textarea'), '改单元格'); });
    await act(async () => button('添加批注').click());
    await act(async () => button('发送 1 条批注').click());
    await act(async () => { await Promise.resolve(); });
    const payload = api.sendFileAnnotations.mock.calls[0][0];
    expect(payload.file_annotations.annotations[0].target).toMatchObject({
      sheet: 'Sheet1', row_start: 1, row_end: 1, column_start: 2, column_end: 2,
    });
    expect(payload.content_blocks.filter(block => block.type === 'image')).toHaveLength(2);
    expect(api.uploadImage).toHaveBeenCalledTimes(2);
  });

  it('waits for the first PDF canvas render after choosing whole-page mode', async () => {
    const api = makeApi();
    mount({ kind: 'pdf', api });
    mountSurface('<div data-file-annotation-pdf-active-page="2"><canvas data-file-annotation-surface="pdf" data-file-annotation-page="2" data-file-annotation-ready="false"></canvas></div>', 'pdf');
    await act(async () => button('批注当前页').click());
    expect(container.querySelector('textarea')).toBeNull();
    expect(container.querySelector('.file-annotation-hint')?.textContent).toContain('正在加载');
    await act(async () => {
      contentRef.current.querySelector('canvas').dataset.fileAnnotationReady = 'true';
      await new Promise(resolve => setTimeout(resolve, 120));
    });
    expect(api.openFileAnnotationBinding).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.file-annotation-popover-target').textContent).toContain('第 2 页');
  });

  it('recaptures the active whole-page mode without resetting the PDF page', async () => {
    const api = makeApi(); mount({ kind: 'pdf', api });
    const wrapper = mountSurface('<div data-file-annotation-pdf-active-page="1"><canvas data-file-annotation-surface="pdf" data-file-annotation-page="1" data-file-annotation-ready="true"></canvas><canvas data-file-annotation-surface="pdf" data-file-annotation-page="2" data-file-annotation-ready="true"></canvas></div>', 'pdf');
    await act(async () => button('批注当前页').click());
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 120)); });
    await act(async () => typeInto(container.querySelector('textarea'), 'Page one'));
    await act(async () => button('添加批注').click());
    await act(async () => { wrapper.querySelector('[data-file-annotation-pdf-active-page]').dataset.fileAnnotationPdfActivePage = '2'; });
    await act(async () => button('批注当前页').click());
    expect(container.querySelector('.file-annotation-editor').dataset.mode).toBe('whole');
    expect(container.querySelector('.file-annotation-popover-target').textContent).toContain('第 2 页');
    await act(async () => typeInto(container.querySelector('textarea'), 'Page two'));
    await act(async () => button('添加批注').click());
    await act(async () => button('发送 2 条批注').click());
    expect(api.sendFileAnnotations).toHaveBeenCalledTimes(1);
    const batch = api.sendFileAnnotations.mock.calls[0][0].file_annotations;
    expect(batch.annotations.map(row => row.target.page)).toEqual([1, 2]);
    expect(api.uploadImage).toHaveBeenCalledTimes(4);
  });

  it('copies the PDF bitmap before waiting for a slow source binding', async () => {
    let resolveBinding;
    const api = makeApi({ openFileAnnotationBinding: vi.fn(() => new Promise(resolve => { resolveBinding = resolve; })) });
    mount({ kind: 'pdf', api });
    const create = document.createElement.getMockImplementation();
    let encodedPixels = JPEG;
    vi.spyOn(document, 'createElement').mockImplementation(tag => {
      const node = create(tag);
      if (tag === 'canvas') node.toDataURL = () => encodedPixels;
      return node;
    });
    mountSurface('<canvas width="1200" height="900" data-file-annotation-surface="pdf" data-file-annotation-page="1" data-file-annotation-ready="true"></canvas>', 'pdf');
    await act(async () => button('框选区域').click());
    dragRegion();
    expect(container.querySelector('textarea')).not.toBeNull();
    await act(async () => typeInto(container.querySelector('textarea'), 'Writing while capture verifies'));
    encodedPixels = 'data:image/jpeg;base64,/9j/2Q==';
    expect(button('添加批注').disabled).toBe(false);
    await act(async () => button('添加批注').click());
    expect(button('添加中').disabled).toBe(true);
    dragRegion([420, 420], [560, 500]);
    expect(api.sendFileAnnotations).not.toHaveBeenCalled();
    await act(async () => { resolveBinding({ open_ref: 'fob_slow', source: BOUND_SOURCE }); });
    expect(api.uploadImage).not.toHaveBeenCalled();
    expect(api.sendFileAnnotations).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Writing while capture verifies');
    await act(async () => button('发送 1 条批注').click());
    const images = api.sendFileAnnotations.mock.calls[0][0].content_blocks.filter(block => block.type === 'image');
    expect(images[0].payload).toMatchObject({ width: 1200, height: 900 });
    expect(api.sendFileAnnotations.mock.calls[0][0].file_annotations.annotations[0].target.rect.x).toBeCloseTo(.0625);
  });

  it.each(['cancel', 'edit', 'binding failure'])('does not apply an early file confirmation after %s', async action => {
    let release, reject;
    const api = makeApi({ openFileAnnotationBinding: vi.fn(() => new Promise((resolve, fail) => {
      release = resolve; reject = fail;
    })) });
    mount({ api }); imageSurface();
    await act(async () => button('框选区域').click());
    dragRegion();
    const editor = container.querySelector('.file-annotation-popover textarea');
    await act(async () => typeInto(editor, '调整标题'));
    await act(async () => editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true })));
    expect(button('添加中').disabled).toBe(true);
    if (action === 'cancel') await act(async () => container.querySelector('.file-annotation-cancel').click());
    if (action === 'edit') await act(async () => typeInto(editor, '修改后的标题'));
    await act(async () => {
      if (action === 'binding failure') reject(new Error('来源验证失败'));
      else release({ open_ref: 'fob_slow', source: BOUND_SOURCE });
    });
    expect(button('发送 1 条批注')).toBeUndefined();
    expect(api.uploadImage).not.toHaveBeenCalled();
    if (action === 'cancel') expect(container.querySelector('.file-annotation-popover')).toBeNull();
    if (action === 'edit') {
      expect(editor.value).toBe('修改后的标题');
      expect(button('添加批注').disabled).toBe(false);
    }
    if (action === 'binding failure') {
      expect(editor.value).toBe('调整标题');
      expect(button('添加批注').disabled).toBe(true);
      expect(container.textContent).toContain('来源验证失败');
    }
  });

  it('retries source verification without losing the selection or typed comment', async () => {
    const api = makeApi();
    api.openFileAnnotationBinding.mockRejectedValueOnce(new Error('网络不可用'));
    mount({ api }); imageSurface();
    await act(async () => button('框选区域').click());
    dragRegion(); await act(async () => { await Promise.resolve(); });
    expect(container.querySelector('.file-annotation-popover-error').textContent).toContain('文件来源验证失败：网络不可用');
    await act(async () => typeInto(container.querySelector('textarea'), 'Keep my comment'));
    await act(async () => button('重试当前选区').click());
    expect(container.querySelector('.file-annotation-popover-error')).toBeNull();
    expect(container.querySelector('textarea').value).toBe('Keep my comment');
    expect(button('添加批注').disabled).toBe(false);
    expect(api.openFileAnnotationBinding).toHaveBeenCalledTimes(2);
  });

  it('pauses at pointerdown, ignores another pointer and uses the actual release point', async () => {
    const { api } = mount({ kind: 'video' }); const { video } = videoSurface();
    await act(async () => button('框选区域').click());
    await act(async () => {
      video.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, clientX: 150, clientY: 150 }));
      window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 2, clientX: 800, clientY: 600 }));
      window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 2, clientX: 800, clientY: 600 }));
    });
    expect(video.pause).toHaveBeenCalled(); expect(container.querySelector('textarea')).toBeNull();
    await act(async () => window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: 400, clientY: 350 })));
    await act(async () => typeInto(container.querySelector('textarea'), '这一帧'));
    await act(async () => button('添加批注').click());
    await act(async () => button('发送 1 条批注').click());
    expect(api.sendFileAnnotations.mock.calls[0][0].file_annotations.annotations[0].target).toMatchObject({
      time_seconds: 12.5, rect: { x: .0625, y: 1 / 12, width: .3125, height: 1 / 3 },
    });
  });

  it('keeps comments across seek invalidation and captures the newly selected frame', async () => {
    const { api } = mount({ kind: 'video' }); const { video } = videoSurface();
    await act(async () => button('批注当前帧').click());
    await act(async () => typeInto(container.querySelector('textarea'), '评论不能丢'));
    await act(async () => { video.currentTime = 18.25; video.dispatchEvent(new Event('seeking')); });
    expect(container.querySelector('textarea').value).toBe('评论不能丢');
    expect(button('添加批注').disabled).toBe(true);
    expect(container.querySelector('[role=alert]').textContent).toContain('评论已保留');
    await act(async () => video.dispatchEvent(new Event('seeked')));
    await act(async () => button('批注当前帧').click());
    expect(container.querySelector('.file-annotation-popover-target').textContent).toContain('0:18.25');
    await act(async () => button('添加批注').click());
    await act(async () => button('发送 1 条批注').click());
    expect(api.sendFileAnnotations.mock.calls[0][0].file_annotations.annotations[0]).toMatchObject({ body: '评论不能丢', target: { time_seconds: 18.25 } });
  });

  it('does not start a region gesture on the video transport controls', async () => {
    const { api } = mount({ kind: 'video' }); const { wrapper } = videoSurface();
    await act(async () => button('框选区域').click());
    await act(async () => {
      wrapper.querySelector('[data-transport]').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, clientX: 150, clientY: 150 }));
      window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, clientX: 400, clientY: 350 }));
    });
    expect(api.openFileAnnotationBinding).not.toHaveBeenCalled();
  });

  it.each(['blur', 'pointercancel', 'lostpointercapture'])('recovers a video selection after %s', async type => {
    mount({ kind: 'video' }); const { video } = videoSurface();
    await act(async () => button('框选区域').click());
    await act(async () => {
      video.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 150, clientY: 150 }));
      window.dispatchEvent(new Event(type));
      window.dispatchEvent(new PointerEvent('pointerup', { clientX: 400, clientY: 350 }));
    });
    expect(container.querySelector('textarea')).toBeNull();
    dragRegion(); await act(async () => { await Promise.resolve(); });
    expect(container.querySelector('textarea')).not.toBeNull();
  });

  it('canceling an edit preserves its original queued comment and screenshot', async () => {
    const { api } = mount({ kind: 'video' }); videoSurface();
    await act(async () => button('批注当前帧').click());
    await act(async () => typeInto(container.querySelector('textarea'), '原始评论'));
    await act(async () => button('添加批注').click());
    await act(async () => container.querySelector('[title="编辑批注"]').click());
    await act(async () => typeInto(container.querySelector('textarea'), '未保存的编辑'));
    await act(async () => button('取消').click());
    expect(container.querySelector('.file-annotation-draft-label').textContent).toBe('原始评论');
    await act(async () => button('发送 1 条批注').click());
    expect(api.sendFileAnnotations.mock.calls[0][0].file_annotations.annotations[0].body).toBe('原始评论');
  });

  it('keeps image evidence when opening the composer resizes the preview, but invalidates zoom', async () => {
    const observers = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback) { this.callback = callback; observers.push(this); }
      observe() {} disconnect() {}
    });
    try {
      mount({ kind: 'image' }); const image = imageSurface();
      await act(async () => button('框选区域').click()); dragRegion();
      await act(async () => typeInto(container.querySelector('textarea'), '布局变化后保留'));
      image.getBoundingClientRect = () => ({ left: 100, top: 50, x: 100, y: 50, width: 400, height: 300 });
      await act(async () => {
        for (const observer of [...observers]) observer.callback([{ target: image }]);
        image.dispatchEvent(new CustomEvent('file-annotation-viewchange', { bubbles: true, detail: { reason: 'resize' } }));
      });
      expect(container.querySelector('textarea').value).toBe('布局变化后保留');
      expect(button('添加批注').disabled).toBe(false);
      await act(async () => image.dispatchEvent(new CustomEvent('file-annotation-viewchange', { bubbles: true, detail: { reason: 'view' } })));
      expect(container.querySelector('textarea')).toBeNull();
    } finally { vi.unstubAllGlobals(); }
  });

  it('repositions and clips the outline after the composer changes the preview bounds', async () => {
    const observers = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback) { this.callback = callback; observers.push(this); }
      observe() {} disconnect() {}
    });
    try {
      mount({ kind: 'video' }); const { video } = videoSurface();
      await act(async () => button('批注当前帧').click());
      video.getBoundingClientRect = () => ({ left: 100, top: 50, x: 100, y: 50, width: 400, height: 300 });
      contentRef.current.getBoundingClientRect = () => ({ left: 100, top: 50, width: 400, height: 200 });
      await act(async () => observers.at(-1).callback([]));
      const outline = container.querySelector('.file-annotation-region-outline');
      expect(outline.style.width).toBe('400px'); expect(outline.style.height).toBe('200px');
      expect(outline.style.left).toBe('100px'); expect(outline.style.top).toBe('50px');
    } finally { vi.unstubAllGlobals(); }
  });

  it('keeps an unfinished comment when switching from a full frame to a region', async () => {
    mount({ kind: 'video' }); videoSurface();
    await act(async () => button('批注当前帧').click());
    await act(async () => typeInto(container.querySelector('textarea'), '选区更精确一些'));
    await act(async () => button('框选区域').click());
    dragRegion(); await act(async () => { await Promise.resolve(); });
    expect(container.querySelector('textarea').value).toBe('选区更精确一些');
    expect(button('添加批注').disabled).toBe(false);
  });

  it('pauses a playing video without moving the playhead when entering a mode', async () => {
    const api = makeApi();
    mount({ kind: 'video', api });
    const wrapper = mountSurface('<div><video data-file-annotation-surface></video></div>', 'video');
    const video = wrapper.querySelector('video');
    video.pause = vi.fn();
    video.currentTime = 12.5;
    await act(async () => button('批注当前帧').click());
    await act(async () => { await Promise.resolve(); });
    expect(video.pause).toHaveBeenCalled();
    expect(video.currentTime).toBe(12.5);
    expect(container.querySelector('textarea')).not.toBeNull();
  });
});
