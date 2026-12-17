import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ImageGalleryPreview } from '../views/messages-view';

const items = ['one', 'two'].map(id => ({ id, payload: { name: id, url: '/uploads/images/' + id + '.png' } }));
const key = (key, options = {}) => act(async () => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));
});
const closeButton = () => document.querySelector('[aria-label="关闭图片预览"]');
const moves = () => animations.filter(a => a.node.classList.contains('image-viewport-scroller'));
const fades = () => animations.filter(a => a.node.getAttribute('role') === 'dialog');
const finish = () => act(async () => fades().at(-1).onfinish());
let root, host, opener, thumbnails, animations, onClose, oldAnimate, width;
const mount = (triggerRef = { current: opener }) => {
  const render = index => root.render(<ImageGalleryPreview
    item={items[index]} index={index} items={items} triggerRef={triggerRef}
    onClose={onClose} onChange={render} />);
  return act(async () => render(0));
};

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  host.className = 'v3-timeline';
  document.body.append(host);
  root = createRoot(host.appendChild(document.createElement('div')));
  onClose = vi.fn(() => root.render(null));
  thumbnails = items.map(({ id }, index) => {
    const button = host.appendChild(document.createElement('button'));
    button.dataset.galleryItemId = id;
    const img = button.appendChild(document.createElement('img'));
    img.style.objectFit = index ? 'cover' : 'contain';
    img.getBoundingClientRect = () => index
      ? { left: 500, top: 50, width: 100, height: 100 }
      : { left: 20, top: 40, width: 200, height: 150 };
    return button;
  });
  opener = thumbnails[0];
  animations = [];
  oldAnimate = Element.prototype.animate;
  Element.prototype.animate = function (frames, options) {
    const animation = { node: this, frames, options, cancel: vi.fn() };
    animations.push(animation);
    return animation;
  };
  vi.spyOn(performance, 'now').mockReturnValue(1000);
  width = 1000;
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(() => width);
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(600);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function () {
    return this.tagName === 'IMG' ? { left: 100, top: 100, width: 800, height: 600 }
      : { left: 0, top: 100, width: 1000, height: 600 };
  });
  vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true);
  vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(800);
  vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(600);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  if (oldAnimate) Element.prototype.animate = oldAnimate;
  else delete Element.prototype.animate;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('expands uniformly from the thumbnail and measures its new position on Escape', async () => {
  await mount();
  expect(moves()[0].frames[0].transform).toBe('translate(-380px, -285px) scale(0.25)');
  expect(moves()[0].frames[1].transform).toBe('none');
  expect(document.activeElement).toBe(closeButton());
  await key('Escape', { isComposing: true });
  expect(fades()).toHaveLength(1);
  opener.firstChild.getBoundingClientRect = () => ({ left: 120, top: 40, width: 200, height: 150 });
  await key('Escape');
  await key('Escape');
  expect(moves()).toHaveLength(2);
  expect(moves()[0].cancel).toHaveBeenCalled();
  expect(moves()[1].frames[1].transform).toBe('translate(-280px, -285px) scale(0.25)');
  expect(moves()[1].options.duration).toBeLessThan(moves()[0].options.duration);
  await finish();
  expect(onClose).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(opener);
});

it('interrupts the entrance on navigation and returns to the new cropped thumbnail', async () => {
  await mount();
  await key('ArrowRight');
  expect(moves()).toHaveLength(1);
  expect(moves()[0].cancel).toHaveBeenCalled();
  await act(async () => closeButton().click());
  expect(moves()[1].frames[1].transform).toContain('translate(50px, -300px) scale(');
  expect(moves()[1].frames[1].clipPath).toBe('inset(0px 200px)');
  await finish();
  expect(document.activeElement).toBe(thumbnails[1]);
});

it.each(['missing', 'offscreen', 'zoomed', 'switched'])('dismisses without a misleading return move when %s', async reason => {
  await mount(reason === 'missing' ? null : { current: opener });
  if (reason === 'offscreen') opener.firstChild.getBoundingClientRect = () => ({ left: 12, top: -900, width: 200, height: 150 });
  if (reason === 'zoomed') await act(async () => document.querySelector('[aria-label="放大图片"]').click());
  if (reason === 'switched') {
    thumbnails[1].remove();
    await key('ArrowRight');
  }
  const count = moves().length;
  await act(async () => document.querySelector('.oc-rich-image-gallery-preview').click());
  expect(moves()).toHaveLength(count);
  await finish();
  expect(onClose).toHaveBeenCalledOnce();
});

it.each(['reduced motion', 'no animation API', 'no layout'])('dismisses immediately with %s', async reason => {
  if (reason === 'reduced motion') vi.stubGlobal('matchMedia', () => ({ matches: true }));
  if (reason === 'no animation API') delete Element.prototype.animate;
  if (reason === 'no layout') width = 0;
  await mount();
  await key('Escape');
  expect(fades()).toHaveLength(0);
  expect(moves()).toHaveLength(0);
  expect(onClose).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(opener);
});

it('cancels an outstanding exit when the gallery unmounts', async () => {
  await mount();
  await key('Escape');
  const exit = fades().at(-1);
  await act(async () => root.render(null));
  expect(exit.cancel).toHaveBeenCalled();
  expect(exit.onfinish).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
});
