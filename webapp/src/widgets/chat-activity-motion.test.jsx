import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ChatMessage from './chat-message';

vi.mock('../api', () => ({ resolveMediaURL: url => url }));

let root, host, animated, originalAnimate;
const first = selector => host.querySelector(selector);
const render = (props, key = 'message') => act(async () => {
  root.render(<ChatMessage key={key} senderIsBot isSelf={false} senderName="小巴" {...props} />);
});
const waiting = { message: { id: 'waiting', content: '' }, replyPending: 'waiting' };
const tool = id => ({ type: 'tool_use', id, name: 'read_file', input: { file_path: id } });
const done = id => ({ type: 'tool_result', tool_use_id: id, content: 'ok' });
const working = (blocks, executionState = 'running') => ({
  message: { id: 100, content: '', content_blocks: blocks },
  executionState, workingOnly: true,
});
const toggle = () => act(async () => first('.v3-working-toggle').click());

beforeEach(() => {
  host = document.createElement('section');
  document.body.append(host);
  root = createRoot(host);
  animated = [];
  originalAnimate = HTMLElement.prototype.animate;
  HTMLElement.prototype.animate = function () { animated.push(this); };
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  if (originalAnimate) HTMLElement.prototype.animate = originalAnimate;
  else delete HTMLElement.prototype.animate;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('keeps the same avatar through the live handoff, preserves dots, and stops activity on disconnect', async () => {
  await render(waiting);
  const identity = first('.cc-execution-identity');
  const avatar = first('.v3-avatar');
  expect(identity.dataset.active).toBe('true');
  expect(host.querySelectorAll('.cc-agent-reply-dots > span')).toHaveLength(5);
  await render(working([tool('one')]));
  expect(first('.v3-avatar')).toBe(avatar);
  expect(identity.dataset.active).toBe('true');
  expect(host.querySelectorAll('.cc-working-dots i')).toHaveLength(3);
  expect(animated).toContain(first('.v3-working-label'));
  await render(working([tool('one')], 'disconnected'));
  expect(identity.dataset.active).toBeUndefined();
  expect(first('.cc-working-dots')).toBeNull();
});

it('only reveals new visible steps and removes the current-step cue when a real result arrives', async () => {
  await render(working([tool('one')]));
  await toggle();
  expect(animated).toHaveLength(0);
  expect(first('[aria-current="step"]').textContent).toContain('one');
  const calls = [tool('one'), done('one'), tool('two')];
  await render(working(calls));
  expect(animated).toEqual([first('[aria-current="step"]')]);
  expect(animated[0].textContent).toContain('two');
  await render(working([...calls, done('two')]));
  expect(first('[aria-current="step"]')).toBeNull();
  await toggle();
  await toggle();
  expect(animated).toHaveLength(1);
  await render(working(calls, 'completed'), 'history');
  await toggle();
  expect(first('[aria-current="step"]')).toBeNull();
  expect(first('.cc-execution-identity').dataset.active).toBeUndefined();
  expect(animated).toHaveLength(1);
});

it('keeps the reply in place and skips the appearance effect when that reply is reopened', async () => {
  await render(waiting);
  const identity = first('.cc-execution-identity');
  const reply = { message: { id: 200, content: '这里是报告。' }, replyArriving: true };
  await render(reply);
  expect(first('.cc-execution-identity')).toBe(identity);
  expect(identity.dataset.active).toBeUndefined();
  expect(first('.cc-reply-content-arrive').textContent).toContain('这里是报告。');
  await render(reply, 'history');
  expect(first('.cc-reply-content-arrive')).toBeNull();
});

it('skips live activity animations under reduced motion while keeping state readable', async () => {
  vi.stubGlobal('matchMedia', query => ({ matches: query.includes('prefers-reduced-motion') }));
  await render(waiting);
  await render(working([tool('one')]));
  await toggle();
  await render(working([tool('one'), done('one'), tool('two')]));
  expect(animated).toHaveLength(0);
  expect(first('[aria-current="step"]').textContent).toContain('two');
});

it('uses the actual image lifecycle, resetting on a changed URL and exposing failures', async () => {
  const image = src => render({ message: { id: 1, content: '', content_blocks: [
    { type: 'image', payload: { url: '/uploads/images/' + src, width: 900, height: 600 } },
  ] } });
  await image('one.png');
  const thumb = first('.oc-rich-image-thumb');
  expect(thumb.dataset.load).toBe('pending');
  expect(parseFloat(thumb.style.aspectRatio)).toBe(1.5);
  await act(async () => thumb.dispatchEvent(new Event('load')));
  expect(thumb.dataset.load).toBe('ready');
  expect(thumb.style.aspectRatio).toBe('');
  await image('two.png');
  const replacement = first('.oc-rich-image-thumb');
  expect(replacement.dataset.load).toBe('pending');
  await act(async () => replacement.dispatchEvent(new Event('error')));
  expect(first('.cc-chat-image-error').textContent).toBe('图片加载失败');
  expect(first('.oc-rich-image-thumb')).toBeNull();
});
