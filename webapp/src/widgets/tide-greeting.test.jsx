import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { TideGreeting } from './tide-greeting';

it('shows dated completions in local time and keeps undated tasks out of the grid', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const proto = HTMLDialogElement.prototype;
  const { showModal, close } = proto;
  proto.showModal = proto.close = () => {};
  const today = new Date();
  const last = new Date(today.getFullYear(), today.getMonth() - 1, 8, 23, 58);
  let opened;
  const tasks = [{ id: 1, name: '整理书单', at: +last }, { id: 2, name: '无日期', at: 0 }];
  try {
    await act(async () => root.render(<TideGreeting openTask={id => { opened = id; }} user={{ uid: 'fixture' }} scene="sun" completedTasks={tasks} />));
    await act(async () => host.querySelector('.q-days').click());
    const dialog = document.querySelector('.q-calendar');
    expect(dialog.textContent).toContain('1 个任务缺少日期');
    expect(dialog.querySelector('.q-records').textContent).toContain('整理书单');
    await act(async () => dialog.querySelector('[aria-label="下个月"]').click());
    await act(async () => dialog.querySelector('[aria-label="上个月"]').click());
    expect(dialog.querySelector('[data-active]').textContent).toBe('8');
    expect(dialog.querySelector('.q-records').textContent).toContain('整理书单');
    await act(async () => dialog.querySelector('.q-month button').click());
    expect(dialog.querySelector('.q-records').textContent).toContain('暂无完成记录');
    await act(async () => dialog.querySelector('.q-return').click());
    await act(async () => dialog.querySelector('.q-records button').click());
    expect(opened).toBe(1);
    expect(document.querySelector('.q-calendar')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    Object.assign(proto, { showModal, close });
  }
});

it('counts the signup date as day one and only offers the hundredth day once reached', async () => {
  const host = document.createElement('div');
  const view = createRoot(host);
  const proto = HTMLDialogElement.prototype;
  const { showModal, close } = proto;
  proto.showModal = proto.close = () => {};
  const today = new Date();
  const render = async daysAgo => {
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - daysAgo);
    await act(async () => view.render(<TideGreeting scene="night" completedTasks={[]}
      user={{ uid:'fixture', created_at:date.toISOString() }} />));
  };
  try {
    await render(98);
    await act(async () => host.querySelector('.q-days').click());
    expect(document.querySelector('.q-keepsakes').textContent).not.toContain('100 天');
    await render(99);
    const button = document.querySelector('.q-keepsakes button:last-child');
    expect(button.textContent).toContain('陪伴第 100 天');
    await act(async () => button.click());
    expect(document.querySelector('.q-month [aria-current]').getAttribute('aria-pressed')).toBe('true');
    await act(async () => document.querySelector('.q-keepsakes button').click());
    expect(document.querySelector('.q-moment').textContent).toContain('初见');
  } finally {
    await act(async () => view.unmount());
    Object.assign(proto, { showModal, close });
  }
});
