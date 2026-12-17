import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FilePreviewPanel, FileVersionAction } from './chat-message';
import { comparisonSource } from './file-version-sources';
import { changedLines, versionText } from './file-version-diff';
import { buildSampleDocx } from '../office/test-fixtures/build-docx';
import { buildPptx } from '../office/test-fixtures/build-pptx';
import { applyOfficeLatestVersion, officeVersionSource } from '../office/version-binding';

vi.mock('../api', () => ({ resolveMediaURL: url => url, getApiBaseURL: () => location.origin }));
const topic = 'grp_7';
const file = (id, name = '总结.txt', type = 'file') => ({
  name, type, url: `/uploads/${type}s/${id}.${name.split('.').at(-1)}`, file_key: `${id}.${name.split('.').at(-1)}`,
});
const message = (id, payload = file(id), extra = {}) => ({ id, topic_id: topic,
  content_blocks: [{ type: 'text', text: 'ok' }, { type: payload.type, payload }], ...extra });
const opened = (id, name) => ({ ...file(id, name),
  annotation_source: { topic_id: topic, message_id: id, attachment_index: 0 } });
const q = selector => document.querySelector(selector);
const click = async selector => act(async () => q(selector).click());
const toggle = async index => click(`.cc-compare-controls button:nth-child(${index})`);
const oldText = '摘要\n成本 80 元\n共同条款\n结束';
const newText = '摘要\n成本 70 元\n共同条款\n<svg onload="alert(1)">\n结束';
let root, container;
beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  vi.stubGlobal('fetch', vi.fn(async url => new Response(url.includes('/1.') ? oldText : newText)));
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('conversation attachment comparison', () => {
  it('requires a deliberate file choice and excludes unrelated or inaccessible sources', async () => {
    const messages = [message(1), message(2), message(3, file(3), { topic_id: 'grp_8' }),
      message(4, file(4), { _pending: true }), message(5, file(5), { _streaming: true }),
      message(6, file(6, '表格.csv')), message(7, { ...file(7), url: 'https://other.test/uploads/files/7.txt' }),
      message(8, file(8, '总结.html')), message(9, { ...file(9), url: '/api/me' }),
      message(10, { ...file(10), artifact_id: 44 }), message(11, { ...file(2), url: file(2).url + '?download=1' })];
    await act(async () => root.render(<FileVersionAction file={opened(2)} topic={topic} messages={messages} />));
    await click('.cc-version-open');
    expect(document.querySelectorAll('.cc-compare-options button')).toHaveLength(1);
    expect(fetch).not.toHaveBeenCalled();
    await act(async () => root.render(<FileVersionAction file={opened(2)} topic="grp_8" messages={messages} />));
    expect(q('.cc-version-dialog')).toBeNull();
    expect(q('.cc-version-open')).toBeNull();
    await act(async () => root.render(<FileVersionAction file={opened(2)} topic={topic} messages={[message(1)]} />));
    expect(q('.cc-version-open')).toBeNull();
  });

  it('compares text in message order, reuses the open preview, and offers only a sanitized draft copy', async () => {
    const messages = [message(1, { ...file(1), unsafe: true }), message(2)];
    const add = vi.fn(() => '已加入');
    const close = vi.fn();
    await act(async () => root.render(<FilePreviewPanel file={opened(1)} comparisonMessages={messages}
      comparisonTopic={topic} onAddComparisonDraft={add} onClose={close} />));
    await click('.cc-version-open');
    await click('.cc-compare-options button');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(q('.cc-compare-text del').textContent).toBe('成本 80 元');
    expect(q('.cc-compare-text ins').textContent).toBe('成本 70 元');
    expect(q('.cc-compare-text svg')).toBeNull();
    await toggle(1);
    expect(q('.cc-compare-text').textContent).toBe(oldText);
    await toggle(2);
    expect(q('.cc-compare-text').textContent).toBe(newText);
    expect(add).not.toHaveBeenCalled();
    await click('.cc-version-dialog footer button');
    const [attachment, destination] = add.mock.calls[0];
    expect(destination).toBe(topic);
    expect(attachment.content.payload).toEqual({ name: '总结.txt', file_key: '1.txt', url: '/uploads/files/1.txt', size: 0 });
    expect(q('.cc-version-dialog a').download).toBe('原版-总结.txt');
    expect(q('.cc-version-dialog footer').textContent).toContain('已加入');
    await act(async () => q('.cc-version-dialog button').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(q('.cc-version-dialog')).toBeNull();
    expect(close).not.toHaveBeenCalled();
  });

  it('keeps the two HTML pages in separate opaque sandboxes across view switches', async () => {
    const name = '页面.html';
    const messages = [message(1, file(1, name)), message(2, file(2, name))];
    await act(async () => root.render(<FileVersionAction file={opened(2, name)} topic={topic} messages={messages} />));
    await click('.cc-version-open');
    await click('.cc-compare-options button');
    const frames = Array.from(document.querySelectorAll('.cc-compare-html iframe'));
    expect(frames).toHaveLength(2);
    for (const frame of frames) {
      expect(frame.getAttribute('sandbox')).not.toContain('allow-same-origin');
      expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
      expect(frame.hasAttribute('data-file-annotation-surface')).toBe(false);
    }
    await toggle(1);
    await toggle(2);
    expect(q('.cc-compare-html').dataset.mode).toBe('after');
    expect(q('.cc-compare-html iframe')).toBe(frames[0]);
    expect(q('.cc-compare-html div:nth-child(2) iframe')).toBe(frames[1]);
  });

  it('supports gallery wipes and isolates keyboard navigation from the outer preview', async () => {
    const items = [1, 2].map(id => ({
      payload: file(id, '草图.png', 'image'), source: comparisonSource(message(id), topic), attachmentIndex: 0,
    }));
    await act(async () => root.render(<FileVersionAction item={items[1]} items={items} topic={topic} />));
    await click('.cc-version-open');
    await click('.cc-compare-options button');
    const range = q('.cc-compare-images input');
    expect(range.type).toBe('range');
    const outer = vi.fn();
    document.addEventListener('keydown', outer);
    range.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    document.removeEventListener('keydown', outer);
    expect(outer).not.toHaveBeenCalled();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(range, '72');
      range.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(q('.cc-compare-images').style.getPropertyValue('--cut')).toBe('72%');
    await toggle(1);
    expect(q('.cc-compare-images').style.getPropertyValue('--cut')).toBe('100%');
    await toggle(3);
    expect(q('.cc-compare-images').style.getPropertyValue('--cut')).toBe('72%');
  });

  it('automatically pairs only a verified Office binding, from either end', async () => {
    const original = opened(1, '纪要.docx');
    const messages = [message(1, file(1, '纪要.docx'))];
    const revision = applyOfficeLatestVersion(original, officeVersionSource(original), file(3, '修订.docx'));
    const render = async value => act(async () => root.render(<FileVersionAction file={value} topic={topic} messages={messages} />));
    await render({ ...original, office_revision: { ...revision, office_version_source: { ...revision.office_version_source, topic_id: 'other' } } });
    expect(q('.cc-version-open')).toBeNull();
    const bytes = await buildSampleDocx();
    fetch.mockImplementation(async () => new Response(bytes));
    await render({ ...original, office_revision: revision });
    await click('.cc-version-open');
    expect(q('.cc-compare-options')).toBeNull();
    expect(q('.cc-compare-controls').textContent).toContain('最新版本');
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([original.url, revision.url]);
    await click('[aria-label="关闭对比"]');
    await render(revision);
    expect(q('.cc-version-open')).not.toBeNull();
  });

  it('cancels stale reads, fails closed and allows retry without replacing the preview', async () => {
    const messages = [message(1), message(2)];
    fetch.mockImplementationOnce(async () => new Response('Forbidden', { status: 403 }));
    await act(async () => root.render(<FileVersionAction file={opened(2)} topic={topic} messages={messages} loadedText={newText} />));
    await click('.cc-version-open');
    await click('.cc-compare-options button');
    expect(q('.cc-compare-content [role="alert"]')).not.toBeNull();
    expect(q('.cc-compare-text')).toBeNull();
    fetch.mockImplementationOnce(() => new Promise(() => {}));
    await click('.cc-compare-content button');
    const signal = fetch.mock.calls.at(-1)[1].signal;
    await click('[aria-label="关闭对比"]');
    expect(signal.aborted).toBe(true);
  });
});

describe('bounded comparison data', () => {
  it('preserves common lines around nonadjacent edits and handles empty or oversized texts', () => {
    expect(changedLines(oldText, newText).map(group => group.type)).toEqual(['same', 'removed', 'added', 'same', 'added', 'same']);
    expect(changedLines('a\r\nb', 'a\nb')).toEqual([]);
    expect(changedLines('', 'x')).toEqual([{ type: 'added', lines: ['x'] }]);
    expect(changedLines('x\n'.repeat(20001), 'x')).toBeNull();
    expect(changedLines('a\n'.repeat(1800), 'b\n'.repeat(1800)).map(group => group.type)).toEqual(['removed', 'added', 'same']);
  });
  it('extracts saved DOCX and PPTX text with the production Office parsers', async () => {
    for (const [kind, fixture, expected] of [['docx', buildSampleDocx, 'Quarterly review'], ['pptx', buildPptx, '季度复盘']]) {
      const bytes = await fixture();
      fetch.mockImplementationOnce(async () => new Response(bytes));
      expect(await versionText({ file: {}, src: '/uploads/files/test.' + kind, kind })).toContain(expected);
    }
  });
});
