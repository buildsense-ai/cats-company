import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ChatMessage from './chat-message';
import { queueFileThumbnail } from '../views/personal-home-thumbnail-renderer';

vi.mock('../api', () => ({ resolveMediaURL: url => url }));
vi.mock('../views/personal-home-thumbnail-renderer', () => ({ queueFileThumbnail: vi.fn() }));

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
  vi.useRealTimers();
  queueFileThumbnail.mockReset();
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
  const dots = first('.v3-working-toggle .cc-agent-reply-dots');
  expect(dots.children).toHaveLength(5);
  expect(identity.querySelector('.v3-working-label').textContent).toBe('正在执行');
  expect(dots.getAttribute('aria-hidden')).toBe('true');
  expect(animated).toContain(first('.v3-working-label'));
  await render(working([tool('one'), done('one'), tool('two')]));
  expect(first('.v3-working-summary').textContent).toBe('2 项');
  expect(animated).not.toContain(first('.v3-working-summary'));
  expect(first('.cc-agent-reply-dots')).toBe(dots);
  await toggle();
  expect(first('.cc-agent-reply-dots')).toBe(dots);
  await render(working([tool('one')], 'disconnected'));
  expect(identity.dataset.active).toBeUndefined();
  expect(first('.cc-agent-reply-dots')).toBeNull();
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

it('keeps completion in the status row below the agent and tool details expandable', async () => {
  await render(waiting);
  const identity = first('.cc-execution-identity');
  const status = first('.v3-working-status');
  expect(status.textContent).toBe('正在思考');
  const message = { id: 15, content: '六个小组都完成了展示。' };
  for (const _streaming of [true, false]) {
    await render({ message: { ...message, _streaming } });
    expect(first('.is-direct-reply .cc-execution-identity')).toBe(identity);
    expect(identity.querySelector('.v3-working-status')).toBe(status);
    expect(status.getAttribute('aria-hidden')).toBe(_streaming ? 'true' : null);
    expect(status.textContent).toBe(_streaming ? '' : '已完成');
    expect(first('.cc-reply-layout-spacer')).toBeNull();
    expect(first('.v3-message-content').textContent).toBe(message.content);
  }
  expect(status.getAttribute('role')).toBe('status');
  expect(identity.querySelector('.v3-msg-name').nextElementSibling).toBe(status.parentElement);
  expect(status.closest('.oc-visually-hidden, [hidden]')).toBeNull();
  await render(working([tool('one'), done('one')], 'completed'));
  expect(first('.is-direct-reply')).toBeNull();
  expect(first('.v3-working-toggle .cc-working-details-label').textContent).toBe('执行详情');
  await toggle();
  expect(first('.v3-working-toggle').getAttribute('aria-expanded')).toBe('true');
});

it('keeps brief finishing acknowledgements quiet, but shows a long wait and failures', async () => {
  vi.useFakeTimers();
  const message = { id: 20, content: '资料已整理好。' };
  await render(waiting);
  await render({ message, executionState: 'finishing' });
  const line = first('.v3-working-status');
  expect(line.textContent).toBe('');
  expect(line.getAttribute('aria-hidden')).toBe('true');
  expect(first('.v3-message-content').textContent).toBe(message.content);
  await act(async () => vi.advanceTimersByTime(1200));
  expect(line.textContent).toBe('已回复，正在收尾');
  expect(line.getAttribute('aria-hidden')).toBeNull();
  await render({ message, executionState: 'completed' });
  expect(line.textContent).toBe('已完成');
  expect(line.closest('.oc-visually-hidden, [hidden], [aria-hidden="true"]')).toBeNull();
  await render(working([tool('read')], 'failed'));
  expect(first('.v3-working-label').textContent).toBe('执行失败');
  expect(first('.cc-agent-reply-dots')).toBeNull();
});

it('keeps the raw tool name in details, outside the answer', async () => {
  const message = { id: 103, type: 'tool_use', content: 'read_file', metadata: { id: 'read', input: { path: '表格.csv' } } };
  await render({ message, workingOnly: true, workingMessages: [message] });
  expect(first('.v3-message-content')).toBeNull();
  expect(first('.v3-working-summary').textContent).toBe('1 项');
});

it('retains the first line during a live tool handoff and reserves streaming actions only once', async () => {
  await render(waiting);
  const spacer = first('.cc-reply-layout-spacer');
  expect(spacer).toBeTruthy();
  await render({ ...working([tool('one')]), replyArriving: true });
  expect(first('.cc-reply-layout-spacer')).toBe(spacer);
  expect(first('.cc-reply-footer-spacer')).toBeTruthy();
  await render(working([tool('one')], 'completed'));
  expect(first('.cc-reply-layout-spacer')).toBeNull();
  expect(first('.cc-reply-footer-spacer')).toBeNull();
  await render({ isConsecutive: true, message: { id: 30, content: '整理', _streaming: true } }, 'answer');
  expect(first('.cc-reply-layout-spacer')).toBeNull();
  expect(first('.cc-reply-footer-spacer')).toBeTruthy();
  await render({ isConsecutive: true, message: { id: 30, content: '整理完成' } }, 'answer');
  expect(first('.cc-reply-footer-spacer')).toBeNull();
  expect(host.querySelectorAll('.v3-message-footer')).toHaveLength(1);
});

const file = (name, extra = {}) => ({ type: 'file', payload: { name, url: '/uploads/files/' + name, ...extra } });
const delivery = (...blocks) => ({ artifactsFirst: true, message: { id: 120, content: '', content_blocks: blocks } });

it('fills one outline and keeps the loaded preview and controls when the summary arrives', async () => {
  const bitmap = 'data:image/png;base64,AA==';
  queueFileThumbnail.mockResolvedValue(bitmap);
  await render(delivery(file('安排.txt', { url: '' })));
  const card = first('.v3-attachment-card');
  expect(first('.cc-agent-file-thumbnail').dataset.load).toBe('pending');
  expect(first('.v3-artifact-main').disabled).toBe(true);
  expect(queueFileThumbnail).not.toHaveBeenCalled();
  const document = file('安排.txt');
  await render(delivery(document));
  expect(first('.v3-artifact-main').disabled).toBe(false);
  const image = first('.cc-agent-file-thumbnail img');
  expect(image.src).toBe(bitmap);
  await act(async () => image.dispatchEvent(new Event('load')));
  expect(image.parentElement.dataset.load).toBe('ready');
  await render(delivery(document, { type: 'text', text: '周五下午开始。' }));
  expect(first('.v3-attachment-card')).toBe(card);
  expect(first('.cc-agent-file-thumbnail img')).toBe(image);
  expect(first('.v3-message-followup-text').textContent).toContain('周五下午');
  await render(delivery(document), 'reopen');
  expect(first('.cc-agent-file-thumbnail').dataset.load).toBe('cached');
  expect(queueFileThumbnail).toHaveBeenCalledTimes(1);
});

it('only renders trusted visible Agent files and keeps actions when a preview fails', async () => {
  let enter;
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback) { enter = () => callback([{ isIntersecting: true }]); }
    observe() {}
    disconnect() {}
  });
  const report = file('汇总.html', { thumbnail: 'https://example.org/tracker.png' });
  await render({ ...delivery(report), isSelf: true });
  expect(first('.cc-agent-file-thumbnail')).toBeNull();
  await render(delivery(file('压缩包.zip'), file('站外.html', { url: 'https://example.org/page.html' })));
  expect(first('.cc-agent-file-thumbnail')).toBeNull();
  await render(delivery(report));
  expect(first('.cc-agent-file-thumbnail img')).toBeNull();
  expect(queueFileThumbnail).not.toHaveBeenCalled();
  queueFileThumbnail.mockRejectedValue(new Error('timeout'));
  await act(async () => enter());
  expect(queueFileThumbnail).toHaveBeenCalledTimes(1);
  expect(first('.cc-agent-file-thumbnail').dataset.load).toBe('error');
  expect(first('.v3-artifact-action').disabled).toBe(false);
  expect(first('a[download]')).toBeTruthy();
});

it('aborts a superseded file render and ignores its late bitmap', async () => {
  let finish;
  queueFileThumbnail.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await render(delivery(file('原版.txt')));
  const signal = queueFileThumbnail.mock.calls[0][1];
  await render(delivery(file('修订版.txt', { thumbnail: '/uploads/images/new.png' })));
  expect(signal.aborted).toBe(true);
  await act(async () => finish('data:image/png;base64,AA=='));
  expect(first('.cc-agent-file-thumbnail img').getAttribute('src')).toBe('/uploads/images/new.png');
});
