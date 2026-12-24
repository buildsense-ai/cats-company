import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { TideGreeting, TaskCalendar } from './tide-greeting';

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

it('reviews dated tasks by year and month and returns to the selected day', async () => {

  const proto = HTMLDialogElement.prototype;
  const { showModal, close } = proto;
  proto.showModal = proto.close = () => {};
  const host = document.createElement('div');
  const view = createRoot(host);
  const year = new Date().getFullYear() - 1;
  const tasks = [
    { id:1, name:'书单', at:+new Date(year, 0, 1) },
    { id:2, name:'年末', at:+new Date(year, 11, 31, 23, 59) },
    { id:3, name:'同一天', at:+new Date(year, 11, 31, 12) },
    { id:4, name:'无日期', at:0 },
    { id:5, name:'未来', at:+new Date(year + 2, 0, 1) },
  ];
  const click = selector => act(async () => document.querySelector(selector).click());
  try {
    await act(async () => view.render(<TaskCalendar annual scene="night" tasks={tasks} close={()=>{}} />));
    expect(document.querySelector('.snow-cover').textContent).toContain('没有找到可用的写信模型');
    await click('.annual-classic');
    const report = document.querySelector('.q-year');
    expect(report.querySelector('.qy-dock button:last-child').disabled).toBe(true);
    await click('.qy-dock button:first-of-type');
    expect(report.querySelector('.qy-drawer').textContent).toContain('书单');
    await click('.qy-drawer header button');
    expect(report.querySelectorAll('.qy-dock button:enabled')).toHaveLength(2);
    await click('.qy-free');
    await click('.qy-dock button:last-child');
    expect(report.textContent).toContain('完成了 3 个任务');
    expect(report.textContent).toContain('有 2 天');
    expect(report.querySelector('.qy-list').textContent).toContain('年末');
    const select = report.querySelector('select');
    const change = value => act(async () => {
      select.value = String(value);
      select.dispatchEvent(new Event('change', { bubbles:true }));
    });
    await click('.qy-drawer header button');
    await change(year + 1);
    await click('.qy-dock button:last-child');
    expect(report.textContent).toContain('还没有完成记录');
    await click('.qy-drawer header button');
    await change(year);
    await click('.qy-free');
    await click('.qy-dock button:last-child');
    await click('.qy-chart button');
    await click('.qy-list button');
    expect(document.querySelector('.q-records').textContent).toContain('书单');
  } finally {
    await act(async () => view.unmount());
    Object.assign(proto, { showModal, close });
  }
});
