import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ChatMarkdown, { TableReadingContext } from './chat-markdown';
import { renderSafeMarkdown } from './markdown-utils';

const html = renderSafeMarkdown([
  '前文', '|项目|数量|\n|---|---|\n|月报|2|',
  '正文', '|姓名|人数|状态|日期|\n|---|---|---|---|\n|张三|4|已完成|周一|',
].join('\n\n'), { plainTextTables: true });
let container, root, updates;
const render = (value, revealing = false) => act(async () => {
  root.render(<ChatMarkdown html={value} revealing={revealing} className="oc-markdown" />);
});

beforeEach(() => {
  updates = new Set();
  vi.stubGlobal('ResizeObserver', class {
    constructor(update) { this.update = update; }
    observe() { updates.add(this.update); }
    disconnect() { updates.delete(this.update); }
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it('only pins a readable first column on actual overflow, including after resizing', async () => {
  await render(html);
  const box = container.querySelectorAll('.oc-table-scroll')[1];
  let width = 540;
  let firstWidth = 100;
  Object.defineProperty(box.parentElement, 'clientWidth', { get: () => width });
  Object.defineProperty(box, 'clientWidth', { get: () => width });
  Object.defineProperty(box, 'scrollWidth', { get: () => Math.max(width, 800) });
  Object.defineProperty(box.querySelector('th'), 'offsetWidth', { get: () => firstWidth });
  Object.defineProperty(box.querySelector('table'), 'offsetWidth', { value: 800 });
  updates.forEach(update => update());
  expect(box.matches('.is-pinned.is-wide.has-right')).toBe(true);
  expect(box.style.scrollPaddingInlineStart).toBe('100px');
  expect(box.tabIndex).toBe(0);
  box.scrollLeft = 260;
  box.dispatchEvent(new Event('scroll'));
  expect(box.matches('.has-left:not(.has-right)')).toBe(true);
  firstWidth = 220;
  updates.forEach(update => update());
  expect(box.matches('.is-wide:not(.is-pinned)')).toBe(true);
  expect(box.style.scrollPaddingInlineStart).toBe('');
  width = 810;
  updates.forEach(update => update());
  expect(box.matches('.is-wide, .is-pinned')).toBe(false);
  expect(box.hasAttribute('tabindex')).toBe(false);
});

it('reserves the last known width on return but clears a stale wide hint before painting', async () => {
  const reading = { key: 'first', positions: new Map(), wideTables: new Set() };
  const seen = [];
  let available = 420;
  const measure = vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function () {
    if (this.matches('.oc-table-frame')) seen.push(this.firstElementChild.classList.contains('is-wide'));
    return available;
  });
  const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function () {
    return this.matches('table') ? 720 : 80;
  });
  const mount = id => act(async () => root.render(
    <TableReadingContext.Provider value={reading}>
      <div key={id} data-search-message-id="42"><ChatMarkdown html={html} /></div>
    </TableReadingContext.Provider>
  ));
  try {
    await mount('initial');
    expect(reading.wideTables.size).toBe(2);
    seen.length = 0;
    available = 900;
    await mount('resized');
    expect(seen[0]).toBe(true);
    expect(container.querySelector('.is-wide')).toBeNull();
    expect(reading.wideTables.size).toBe(0);
  } finally {
    width.mockRestore();
    measure.mockRestore();
  }
});

it('keeps horizontal reading positions separate by conversation, message and table', async () => {
  const positions = new Map();
  const open = async (key, id, store = positions) => {
    await act(async () => root.render(
      <TableReadingContext.Provider value={{ key, positions: store }}>
        <div key={key + id} data-search-message-id={id}><ChatMarkdown html={html} /></div>
      </TableReadingContext.Provider>
    ));
    return [...container.querySelectorAll('.oc-table-scroll')];
  };
  const move = (box, offset) => {
    box.scrollLeft = offset;
    box.dispatchEvent(new Event('scroll'));
  };
  const boxes = await open('first', 42);
  move(boxes[0], 90);
  move(boxes[1], 160);
  expect((await open('second', 42))[1].scrollLeft).toBe(0);
  expect((await open('first', 43))[1].scrollLeft).toBe(0);
  const restored = await open('first', 42);
  expect(restored.map(box => box.scrollLeft)).toEqual([90, 160]);
  move(restored[0], 0);
  expect(positions.size).toBe(1);
  expect((await open('first', 42, new Map()))[1].scrollLeft).toBe(0);
});

it('links a top scrollbar only to its own table when both dimensions overflow', async () => {
  await render(html);
  const box = container.querySelector('.oc-table-scroll');
  const rail = box.parentElement.querySelector('.oc-table-rail');
  let height = 120;
  Object.defineProperty(box.parentElement, 'clientWidth', { value: 500 });
  Object.defineProperty(box, 'clientWidth', { value: 464 });
  Object.defineProperty(box, 'scrollWidth', { value: 1080 });
  Object.defineProperties(box.querySelector('table'), {
    offsetHeight: { get: () => height }, offsetWidth: { value: 1080 },
  });
  updates.forEach(update => update());
  expect(rail.hidden).toBe(true);
  height = window.innerHeight + 500;
  updates.forEach(update => update());
  expect(rail.hidden).toBe(false);
  expect(rail.max).toBe('616');
  expect(container.querySelectorAll('.oc-table-rail:not([hidden])')).toHaveLength(1);
  rail.value = '323';
  rail.dispatchEvent(new Event('input', { bubbles: true }));
  expect(box.scrollLeft).toBe(323);
  box.scrollLeft = 616;
  box.dispatchEvent(new Event('scroll'));
  expect(rail.value).toBe('616');
  height = 180;
  window.dispatchEvent(new Event('resize'));
  expect(rail.hidden).toBe(true);
});

it('opens the chosen table after streaming, without changing quote text or the original scroll position', async () => {
  await render(html, true);
  const text = container.textContent;
  expect(updates.size).toBe(0);
  expect(container.querySelector('.oc-table-expand')).toBeNull();
  await render(html);
  expect(container.textContent).toBe(text);
  const trigger = container.querySelectorAll('.oc-table-expand')[1];
  const original = trigger.previousElementSibling;
  original.scrollLeft = 170;
  trigger.focus();
  await act(async () => trigger.click());
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog.querySelector('table').textContent).toBe(original.textContent);
  expect(dialog.querySelectorAll('table')).toHaveLength(1);
  expect(document.activeElement).toBe(dialog.querySelector('.oc-table-scroll'));
  document.activeElement.scrollLeft = 30;
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(original.scrollLeft).toBe(170);
  await render('<p>下一条</p>');
  expect(updates.size).toBe(0);
  expect(container.textContent).toBe('下一条');
});
