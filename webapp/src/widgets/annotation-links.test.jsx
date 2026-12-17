import React, { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import AnnotationDraftCards from './annotation-draft-cards';
import FileAnnotationEditor from './file-annotation-editor';
import { fileRegion, locateFileRegion } from '../utils/file-annotation-regions';
import { connectHTMLPreview, htmlPreviewTarget } from '../utils/html-preview-bridge';
import { applicationAnnotationArrival } from '../utils/annotation-arrival';

const source = { topic_id: 'grp_1', message_id: 42, attachment_index: 0 };
const file = { type: 'image', name: 'diagram.png', url: '/uploads/images/diagram.png', size: 123 };
const api = {
  openFileAnnotationBinding: async () => ({
    open_ref: 'fob_test', source: { ...source, ...file, version: 'a'.repeat(64) },
  }),
  revokeFileAnnotationBinding: async () => {},
};
const box = (left, top, width, height) => ({ left, top, x: left, y: top, right: left + width, bottom: top + height, width, height });
const rect = { x: .25, y: .5, width: .25, height: .25 };
let host, view, toolbarRef, contentRef, scroller, img;
const find = selector => host.querySelector(selector);
const click = element => act(async () => element.click());
const mouse = (element, type) => act(async () => element.dispatchEvent(new MouseEvent(type, { bubbles: true })));

function Harness({ cards = true, selected = source }) {
  const [summary, update] = useState(null);
  return <>
    <FileAnnotationEditor api={api} file={file} kind="image" toolbarRef={toolbarRef} contentRef={contentRef}
      sendInChat source={selected} onDraftSummaryChange={update} startInRegion />
    {cards && summary?.entries.length > 0 && <AnnotationDraftCards {...summary} />}
  </>;
}

beforeEach(() => {
  host = document.createElement('section');
  host.innerHTML = '<header></header><main><div class="image-viewport-scroller"><img data-file-annotation-surface="image"></div></main><footer></footer>';
  document.body.append(host);
  contentRef = { current: find('main') };
  toolbarRef = { current: find('header') };
  view = createRoot(find('footer'));
  scroller = find('.image-viewport-scroller');
  scroller.getBoundingClientRect = () => box(100, 100, 400, 300);
  img = find('img');
  img.getBoundingClientRect = () => box(100 - scroller.scrollLeft, 100 - scroller.scrollTop, 800, 600);
  Object.defineProperties(img, { naturalWidth: { value: 800 }, naturalHeight: { value: 600 }, complete: { value: true } });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn(), strokeRect: vi.fn() });
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,/9j/2Q==');
});
afterEach(async () => {
  await act(async () => view.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function queue() {
  await act(async () => view.render(<Harness />));
  await act(async () => {
    img.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 160, clientY: 160 }));
    window.dispatchEvent(new PointerEvent('pointerup', { clientX: 320, clientY: 280 }));
  });
  const input = find('textarea');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '请调整这里');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click(find('.file-annotation-popover-actions button:last-child'));
}

it('links the saved area and composer by id in both directions and keeps editing and deletion separate', async () => {
  await queue();
  const marker = find('.file-annotation-saved-region');
  const card = find('.v3-file-annotation-card');
  expect(marker.style.left).toBe('160px');
  await mouse(card, 'mouseover');
  expect(marker.dataset.highlighted).toBe('true');
  await mouse(card, 'mouseout');
  expect(marker.dataset.highlighted).toBeUndefined();
  await mouse(marker, 'mouseover');
  expect(card.dataset.highlighted).toBe('true');
  await mouse(marker, 'mouseout');
  await click(marker);
  expect(find('textarea').value).toBe('请调整这里');
  expect(card.dataset.editing).toBe('true');
  await click(find('.file-annotation-cancel:not(.file-annotation-mobile-delete)'));
  await click(find('[aria-label="删除批注 1"]'));
  expect(find('.file-annotation-saved-region')).toBeNull();
  expect(find('.v3-file-annotation-card')).toBeNull();
});

it('uses the scaled image after panning and only scrolls the preview on an explicit activation', async () => {
  await queue();
  const marker = find('.file-annotation-saved-region');
  const locate = find('[aria-label="定位批注 1"]');
  img.getBoundingClientRect = () => box(100 - scroller.scrollLeft, 100 - scroller.scrollTop, 1600, 1200);
  scroller.scrollLeft = 600;
  await act(async () => scroller.dispatchEvent(new Event('scroll')));
  expect(marker.hidden).toBe(true);
  await mouse(locate, 'mouseover');
  await act(async () => locate.focus());
  await mouse(locate, 'mouseout');
  expect(marker.dataset.highlighted).toBe('true');
  expect(scroller.scrollLeft).toBe(600);
  await click(locate);
  expect(scroller.scrollLeft).toBe(80);
  await click(find('[data-selection="region"]'));
  await act(async () => scroller.dispatchEvent(new Event('scroll')));
  expect(find('.file-annotation-hint')).toBeNull();
  expect(marker.hidden).toBe(false);
  expect(marker.style.width).toBe('320px');
  expect(find('textarea')).toBeNull();
  await act(async () => view.render(<Harness selected={{ ...source, message_id: 43 }} />));
  expect(find('.file-annotation-saved-region')).toBeNull();
  expect(find('.v3-file-annotation-card')).toBeNull();
});

it('flies the real crop into its own thumbnail once, removes it on unmount and never replays a parked card', async () => {
  const cancel = vi.fn();
  const animate = vi.fn(() => ({ cancel }));
  Object.defineProperty(HTMLElement.prototype, 'animate', { value: animate, configurable: true });
  vi.spyOn(HTMLButtonElement.prototype, 'getBoundingClientRect').mockReturnValue(box(10, 480, 30, 24));
  try {
    await queue();
    expect(animate).toHaveBeenCalledTimes(1);
    const ghost = document.querySelector('.file-annotation-arrival');
    expect(ghost.style.left).toBe('160px');
    expect(ghost.style.width).toBe('160px');
    expect(ghost.src).toBe(find('.v3-file-annotation-card-thumbnail img').src);
    expect(animate.mock.calls[0][0][1].transform).toContain('translate(-150px, 320px)');
    await act(async () => view.render(<Harness cards={false} />));
    expect(cancel).toHaveBeenCalledOnce();
    expect(ghost.isConnected).toBe(false);
    await act(async () => view.render(<Harness />));
    expect(animate).toHaveBeenCalledTimes(1);
  } finally { delete HTMLElement.prototype.animate; }
});

it('respects reduced motion and opens the saved application screenshot instead of promising an app jump', async () => {
  vi.stubGlobal('matchMedia', query => ({ matches: query.includes('prefers-reduced-motion') }));
  const onEdit = vi.fn();
  const draft = { id: 'draft', body: '标题', thumbnail: 'data:image/jpeg;base64,/9j/2Q==',
    arrival: applicationAnnotationArrival({ frame: img, target: { rect } }) };
  await act(async () => view.render(<AnnotationDraftCards previewEvidence entries={[draft]} onEdit={onEdit} />));
  await click(find('.v3-file-annotation-card-locate'));
  expect(onEdit).toHaveBeenCalledExactlyOnceWith('draft');
  expect(find('.v3-file-annotation-card-locate').title).toContain('查看原截图');
  expect(document.querySelector('.file-annotation-arrival')).toBeNull();
});

it('targets a virtual PDF page by its shell and never paints the visible page or a partially rendered canvas', () => {
  host.innerHTML = '<div class="v3-mobile-pdf-viewport"><div class="v3-mobile-pdf-pages"><div><canvas data-file-annotation-surface="pdf" data-file-annotation-page="1" data-file-annotation-ready="true"></canvas></div><div></div></div></div>';
  const viewport = find('.v3-mobile-pdf-viewport');
  const shell = find('.v3-mobile-pdf-pages').lastElementChild;
  viewport.getBoundingClientRect = () => box(0, 0, 400, 300);
  shell.getBoundingClientRect = () => box(0, 900 - viewport.scrollTop, 400, 600);
  const target = { page: 2, rect };
  expect(fileRegion(host, 'pdf', target)).toBeNull();
  locateFileRegion(host, { kind: 'pdf', target });
  expect(viewport.scrollTop).toBe(1125);
  shell.innerHTML = '<canvas data-file-annotation-surface="pdf" data-file-annotation-page="2" data-file-annotation-ready="false"></canvas>';
  shell.firstChild.getBoundingClientRect = shell.getBoundingClientRect;
  expect(fileRegion(host, 'pdf', target)).toBeNull();
  shell.firstChild.dataset.fileAnnotationReady = 'true';
  expect(fileRegion(host, 'pdf', target).rect).toEqual({ left: 100, top: 75, width: 100, height: 150 });
});

it('rejects HTML highlights after scrolling and after a fresh iframe session at identical coordinates', () => {
  const frame = document.createElement('iframe');
  frame.dataset.fileAnnotationSurface = 'html';
  frame.getBoundingClientRect = () => box(100, 100, 800, 600);
  host.replaceChildren(frame);
  vi.stubGlobal('MessageChannel', class {
    port1 = { start() {}, postMessage() {}, close() {} };
    port2 = { close() {} };
  });
  vi.spyOn(frame.contentWindow, 'postMessage').mockImplementation(() => {});
  const viewport = { width: 800, height: 600, scroll_x: 0, scroll_y: 0, revision: 0 };
  let connection = connectHTMLPreview(frame, 'first');
  connection.port.onmessage({ data: { type: 'state', viewport } });
  const target = htmlPreviewTarget(frame, rect);
  expect(fileRegion(host, 'html', target).rect.top).toBe(400);
  connection.port.onmessage({ data: { type: 'state', viewport: { ...viewport, scroll_y: 100, revision: 1 } } });
  expect(fileRegion(host, 'html', target)).toBeNull();
  connection = connectHTMLPreview(frame, 'next');
  connection.port.onmessage({ data: { type: 'state', viewport } });
  expect(locateFileRegion(host, { kind: 'html', target })).toContain('无法准确定位');
  connection.dispose();
});
