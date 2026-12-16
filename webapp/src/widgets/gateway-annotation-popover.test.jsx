import React, { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';
import { afterEach, expect, test, vi } from 'vitest';
import { GatewayAnnotationPopover } from './cloud-artifacts-panel';

let root;
let container;
let frame;
afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove(); frame?.remove();
});

async function mountPopover(screenshotResult = Promise.resolve({ screenshots: [] }), destinationLabel, props = {}) {
  container = document.createElement('div');
  frame = document.createElement('iframe');
  document.body.append(container, frame);
  root = createRoot(container);
  const onScreenshot = vi.fn().mockReturnValue(screenshotResult);
  const onSubmit = vi.fn();
  const onCancel = vi.fn();
  const capture = { frame, target: { rect: { x: .1, y: .1, width: .2, height: .2 } } };
  await act(async () => root.render(<StrictMode><GatewayAnnotationPopover capture={capture}
    onScreenshot={onScreenshot} onSubmit={onSubmit} onCancel={onCancel} destinationLabel={destinationLabel} {...props} /></StrictMode>));
  return { onScreenshot, onSubmit, onCancel, capture };
}

test('StrictMode starts one renderer job instead of racing a canceled mount', async () => {
  const { onScreenshot } = await mountPopover();
  expect(onScreenshot).toHaveBeenCalledTimes(1);
  expect(onScreenshot.mock.calls[0][1].aborted).toBe(false);
  expect(document.querySelector('.gateway-annotation-popover-actions button:last-child').title).toBe('发送至原会话');
});

test('shows the application conversation as the review destination', async () => {
  await mountPopover(undefined, '应用批注会话');
  expect(document.querySelector('.gateway-annotation-popover-actions button:last-child').title).toBe('发送至应用批注会话');
});

test('uses the compact file annotation composer and makes screenshot evidence optional to view', async () => {
  await mountPopover(Promise.resolve({ screenshots: [{ role: 'full', data_url: 'data:image/jpeg;base64,test' }] }));
  const composer = document.querySelector('.file-annotation-popover[data-anchored]');
  const evidence = composer.querySelector('.gateway-annotation-screenshots');
  const toggle = composer.querySelector('.gateway-annotation-evidence-toggle');
  expect(composer.querySelector('textarea').placeholder).toBe('描述这里需要怎样修改…');
  expect(evidence.hidden).toBe(true);
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  await act(async () => toggle.click());
  expect(evidence.hidden).toBe(false);
  expect(evidence.querySelector('img').alt).toBe('应用视口截图');
});

test('comment limits count Unicode characters consistently with the server', async () => {
  const { onSubmit } = await mountPopover();
  const input = document.querySelector('.gateway-annotation-popover textarea');
  const comment = '🐈'.repeat(2000);
  await act(async () => {
    input.value = comment;
    Simulate.change(input);
  });
  const button = document.querySelector('.gateway-annotation-popover-actions button:last-child');
  expect(button.disabled).toBe(false);
  await act(async () => button.click());
  expect(onSubmit.mock.calls[0][1]).toBe(comment);
});

test('explicit text-only choice cancels capture and ignores late screenshot pixels', async () => {
  let complete;
  const { onSubmit, onScreenshot } = await mountPopover(new Promise(resolve => { complete = resolve; }));
  const input = document.querySelector('.gateway-annotation-popover textarea');
  await act(async () => { input.value = '先发送文字'; Simulate.change(input); });
  await act(async () => document.querySelector('.gateway-annotation-screenshots input').click());
  expect(onScreenshot.mock.calls[0][1].aborted).toBe(true);
  await act(async () => complete({ screenshots: [{ role: 'full', data_url: 'data:image/jpeg;base64,late' }] }));
  expect(document.querySelector('.gateway-annotation-screenshots img')).toBeNull();
  await act(async () => document.querySelector('.gateway-annotation-popover-actions button:last-child').click());
  expect(onSubmit.mock.calls[0].slice(1)).toEqual(['先发送文字', null]);
});

test.each([
  { review: true, rgb: [255, 255, 255] },
  { review: false, rgb: [253, 252, 253] },
  { review: true, rgb: [29, 29, 36] },
  { review: false, rgb: [29, 29, 36] },
])('blocks an empty embedded crop and preserves the comment on retry (review=$review, rgb=$rgb)', async ({ review, rgb }) => {
  const decode = vi.fn().mockResolvedValue(undefined);
  const getImageData = vi.fn()
    .mockReturnValueOnce({ data: new Uint8ClampedArray([...rgb, 255, ...rgb, 255]) })
    .mockReturnValueOnce({ data: new Uint8ClampedArray([29, 29, 36, 255, 175, 178, 191, 255]) });
  const context = { getImageData, drawImage: vi.fn() };
  const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context);
  vi.stubGlobal('Image', class { decode = decode; naturalWidth = 120; naturalHeight = 64; });
  try {
    const screenshots = ['full', 'crop'].map(role => ({ role, data_url: 'data:image/jpeg;base64,' + role }));
    const { onSubmit } = await mountPopover(Promise.resolve({ screenshots, warnings: ['embedded-content'] }), undefined, { review });
    const dialog = document.querySelector('.gateway-annotation-popover');
    const input = dialog.querySelector('textarea');
    const send = dialog.querySelector('.gateway-annotation-popover-actions button:last-child');
    await act(async () => { input.value = '点击日期框'; Simulate.change(input); });
    expect(dialog.querySelector('[role=alert]').textContent).toContain('空白');
    expect(context.drawImage.mock.calls[0][0].src).toBe(screenshots[1].data_url);
    expect(send.disabled).toBe(true);
    expect(onSubmit).not.toHaveBeenCalled();
    await act(async () => dialog.querySelector('.file-annotation-retry').click());
    expect(input.value).toBe('点击日期框');
    expect(send.disabled).toBe(false);
    await act(async () => send.click());
    expect(onSubmit.mock.calls[0][2].screenshots).toEqual(review ? screenshots.slice(1) : screenshots);
  } finally {
    getContext.mockRestore();
    vi.unstubAllGlobals();
  }
});

test.each([
  { warnings: ['embedded-frame'], pixels: [29, 29, 36, 255, 40, 40, 48, 255] },
  { warnings: ['embedded-content'], pixels: [32, 45, 65, 255, 32, 45, 65, 255] },
  { warnings: ['sensitive-content-masked'], pixels: [29, 29, 36, 255, 29, 29, 36, 255] },
])('keeps low-contrast content, color swatches and unrelated masked screenshots ($warnings)', async ({ warnings, pixels }) => {
  const screenshots = [{ role: 'crop', data_url: 'data:image/jpeg;base64,crop' }];
  const context = { drawImage: vi.fn(), getImageData: () => ({ data: new Uint8ClampedArray(pixels) }) };
  const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context);
  vi.stubGlobal('Image', class { async decode() {} naturalWidth = 2; naturalHeight = 1; });
  try {
    const { onSubmit } = await mountPopover(Promise.resolve({ screenshots, warnings }));
    const dialog = document.querySelector('.gateway-annotation-popover');
    const input = dialog.querySelector('textarea');
    await act(async () => { input.value = '请检查配色'; Simulate.change(input); });
    await act(async () => dialog.querySelector('.gateway-annotation-popover-actions button:last-child').click());
    expect(onSubmit.mock.calls[0][2].screenshots).toEqual(screenshots);
  } finally {
    getContext.mockRestore();
    vi.unstubAllGlobals();
  }
});

test.each(['crop', 'pair', 'text'])('app review sends exactly the chosen screenshot scope (%s)', async scope => {
  const screenshots = ['full', 'crop'].map(role => ({ role, data_url: 'data:image/jpeg;base64,' + role }));
  const { onSubmit } = await mountPopover(Promise.resolve({ screenshots }), '发给此应用的助手，回复见批注记录',
    { review: true, draftLabel: '添加批注' });
  const dialog = document.querySelector('.gateway-annotation-popover');
  expect(dialog.textContent).toContain('发给此应用的助手，回复见批注记录');
  const toggle = dialog.querySelector('.gateway-annotation-evidence-toggle');
  expect(toggle.textContent).toContain('选区截图');
  await act(async () => toggle.click());
  const [viewport, textOnly] = dialog.querySelectorAll('input');
  expect(viewport.checked).toBe(false);
  if (scope === 'pair') await act(async () => viewport.click());
  if (scope === 'text') await act(async () => textOnly.click());
  const input = dialog.querySelector('textarea');
  await act(async () => { input.value = '修正标题'; Simulate.change(input); });
  await act(async () => dialog.querySelector('.gateway-annotation-popover-actions button:last-child').click());
  const submitted = onSubmit.mock.calls[0][2];
  if (scope === 'text') expect(submitted).toBeNull();
  else expect(submitted.screenshots).toEqual(scope === 'pair' ? screenshots : screenshots.slice(1));
});

test('composition Enter does not send even with a ready screenshot', async () => {
  const { onSubmit, onCancel } = await mountPopover();
  const input = document.querySelector('.gateway-annotation-popover textarea');
  await act(async () => { input.value = '修改标题'; Simulate.change(input); });
  expect(document.querySelector('.gateway-annotation-popover-actions button:last-child').disabled).toBe(false);
  await act(async () => Simulate.keyDown(input, { key: 'Enter', metaKey: true, nativeEvent: { isComposing: true } }));
  await act(async () => Simulate.keyDown(input, { key: 'Escape', nativeEvent: { isComposing: true } }));
  expect(onSubmit).not.toHaveBeenCalled(); expect(onCancel).not.toHaveBeenCalled();
});
