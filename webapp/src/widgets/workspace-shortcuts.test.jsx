import React, { act, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { recentApps, rememberApp } from '../utils/recent-apps';
import { RunningTasks, RecentAppTrigger } from './sidebar-access';
import { quickActions, useTaskJourney } from './task-journey';
import { useSavedPrompts, readPrompts } from './saved-prompts';
import { restoreAttachment } from './file-version-sources';
import { commandMatchesDraft } from './command-palette';

let container;
let root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  localStorage.clear();
  sessionStorage.clear();
});
const render = element => act(() => { root.render(element); });
const button = label => document.querySelector('[aria-label="' + label + '"]');
const click = node => act(() => node.click());
const key = (node, value) => act(() => {
  node.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }));
});

it('keeps only five titles and identifiers for this tab and account, with the last launch first', () => {
  for (let i = 1; i < 8; i++) rememberApp(1, i, '应用 ' + i);
  rememberApp(1, 4, '改名后');
  expect(recentApps(1).map(r => r.id)).toEqual(['4', '7', '6', '5', '3']);
  expect(recentApps(2)).toEqual([]);
  expect(recentApps(1)[0]).toEqual({ id: '4', title: '改名后' });
  sessionStorage.setItem(sessionStorage.key(0), 'bad json');
  expect(recentApps(1)).toEqual([]);
});

it('retains the main click while supporting keyboard access and Escape in recent applications', () => {
  const normal = vi.fn();
  const recent = vi.fn();
  rememberApp(1, 'a', '教学');
  render(<RecentAppTrigger uid={1} onOpen={recent}>{props =>
    <button {...props} onClick={normal}>应用</button>}</RecentAppTrigger>);
  const anchor = container.querySelector('button');
  click(anchor);
  expect(normal).toHaveBeenCalledOnce();
  key(anchor, 'ArrowDown');
  expect(document.activeElement.textContent).toBe('教学');
  key(document.activeElement, 'Escape');
  expect(document.activeElement).toBe(anchor);
  expect(button('最近使用的应用')).toBeNull();
  key(anchor, 'ArrowRight');
  click(document.activeElement);
  expect(recent).toHaveBeenCalledWith({ id: 'a', title: '教学' });
});

const entry = (id, state, expires) => ({ chat: { id, name: '任务' + id }, status: { state }, expires });
it('pulses only the executing count and keeps the open progress list accessible when work ends', () => {
  render(<RunningTasks items={[entry(1, 'running'), entry(2, 'waiting'), entry(3, 'running')]} />);
  const trigger = button('执行中 2，等待中 1');
  expect(trigger.textContent).toBe('执行中2');
  expect(trigger.querySelector('svg')).toBeNull();
  expect(trigger.querySelector('.cc-live-task-count').dataset.state).toBe('running');
  click(trigger);

  render(<RunningTasks items={[entry(1, 'completed'), entry(2, 'waiting'), entry(3, 'completed')]} />);
  expect(trigger.textContent).toBe('等待中1');
  expect(trigger.querySelector('.cc-live-task-count').dataset.state).toBe('waiting');

  render(<RunningTasks items={[entry(2, 'completed')]} />);
  expect(trigger.textContent).toBe('任务进度');
  expect(trigger.querySelector('.cc-live-task-count')).toBeNull();
  click(trigger);
  expect(container.querySelector('.cc-live-task-trigger')).toBeNull();
});

it('retains the target under the pointer when it finishes and appends new work', () => {
  const select = vi.fn();
  render(<RunningTasks items={[entry(1, 'running'), entry(2, 'waiting')]} onSelect={select} />);
  click(button('执行中 1，等待中 1'));
  render(<RunningTasks items={[entry(3, 'running'), entry(2, 'waiting'), entry(1, 'completed')]} onSelect={select} />);
  const rows = button('任务进度').querySelectorAll('button');
  expect([...rows].map(r => r.textContent)).toEqual(['任务1已完成', '任务2等待中', '任务3执行中']);
  click(rows[0]);
  expect(select).toHaveBeenCalledWith({ id: 1, name: '任务1' });
  expect(button('任务进度')).toBeNull();
});

it('removes the last expired task without requiring another websocket message', () => {
  vi.useFakeTimers();
  render(<RunningTasks items={[entry(1, 'running', Date.now() + 600)]} />);
  expect(button('执行中 1')).toBeTruthy();
  act(() => { vi.advanceTimersByTime(700); });
  expect(container.textContent).toBe('');
});

it('returns through tasks, discards a forward branch and never navigates into another account', () => {
  function History({ uid }) {
    const [id, choose] = useState('A');
    const index = useRef();
    index.current = { uid, tasks: ['A','B','C'].map(id => ({ id })), selectConversation: row => choose(row.id) };
    const controls = useTaskJourney(uid, id, index);
    return <>{controls}<output>{id}</output>
      <button onClick={() => choose('B')}>B</button><button onClick={() => choose('C')}>C</button></>;
  }
  render(<History uid={1} />);
  click(container.querySelector('output + button'));
  click(button('返回上一个任务'));
  expect(container.querySelector('output').textContent).toBe('A');
  click(button('前进到下一个任务'));
  expect(container.querySelector('output').textContent).toBe('B');
  click(button('返回上一个任务'));
  click(container.lastElementChild);
  expect(button('前进到下一个任务')).toBeNull();
  render(<History uid={2} />);
  expect(button('返回上一个任务')).toBeNull();
});

it('uses group agent membership even without a running status, once per assistant', () => {
  const agent = { uid: 3, display_name: '助手' };
  const index = { uid: 1, tasks: [{ name: '会话' }, { name: '第二次' }], agentIds: () => ['3'],
    agentById: new Map([['3', agent]]), handleSelectAgent: vi.fn() };
  const list = quickActions({ uid: 1, index });
  expect(list.filter(item => item.label === '助手')).toHaveLength(1);
  list.find(item => item.label === '助手').run();
  expect(index.handleSelectAgent).toHaveBeenCalledWith(agent);
  expect(quickActions({ uid: 2, index }).every(item => item.group === '快捷操作')).toBe(true);
});

it('creates, updates and deletes local prompts without replacing built-in commands', () => {
  let saved;
  function Prompts({ uid }) {
    saved = useSavedPrompts(uid);
    return null;
  }
  render(<Prompts uid={1} />);
  const row = { id: 'test', label: 'clear', text: '整理为表格' };
  act(() => saved.save(row));
  expect(commandMatchesDraft('/clear', saved.rows).commands.map(c => c.name)).toEqual(['/saved-test','/clear']);
  expect(commandMatchesDraft('/', saved.rows, false).commands).toHaveLength(1);
  act(() => saved.save({ ...row, text: '配上图' }));
  expect(readPrompts(1)[0].text).toBe('配上图');
  render(<Prompts uid={2} />);
  expect(saved.rows).toEqual([]);
  render(<Prompts uid={1} />);
  act(() => saved.save(row, true));
  expect(readPrompts(1)).toEqual([]);
});

it('restores only the original loaded attachment without requesting annotation or opening external URLs', () => {
  const bookmark = { messageId: 4, index: 0 };
  const payload = { url: '/uploads/files/demo.txt', name: '内容', start_annotation: true, office_latest: {} };
  const message = { topic_id: 'grp_1', seq_id: 4, content_blocks: [{ type: 'text' }, { type: 'file', payload }] };
  const restore = () => restoreAttachment(bookmark, 'grp_1', [message]);
  expect(restore().url).toBe(payload.url);
  expect(restore().start_annotation).toBeUndefined();
  expect(restore().office_latest).toBeUndefined();
  expect(restoreAttachment(bookmark, 'grp_2', [message])).toBeNull();
  expect(restoreAttachment(bookmark, 'grp_1', [])).toBeNull();
  payload.url = 'https://other.invalid/uploads/files/test.txt';
  expect(restore()).toBeNull();
  message._deleted = true;
  payload.url = '/uploads/files/demo.txt';
  expect(restore()).toBeNull();
});
