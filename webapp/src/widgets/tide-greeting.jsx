import { journalKey, useJournal } from './tide-journal';
import React, { useState } from 'react';

const messages = {
  sun: ['太阳冒头啦', '窗边的小苗又长高了一点。'],
  clouds: ['云在慢慢走', '今天的想法，想飘到哪里？'],
  overcast: ['今天有些阴', '留一段安静的时间给自己。'],
  fog: ['雾还没散', '从一句话开始，也很好。'],
  rain: ['下起小雨了', '听着雨声，理一理思绪吧。'],
  shower: ['窗外雨正大', '把灵感写在雨点之间。'],
  snow: ['落雪啦', '雪落得很轻，今天慢慢来。'],
  dusk: ['天边有晚霞', '趁天色还暖，记下今天的发现。'],
  night: ['星星亮了', '还有什么想法没睡？'],
  quiet: ['你好', ''],
};

export function TideGreeting({ user, scene, completed }) {
  const [alternate, change] = useState(false);
  const [detail, setDetail] = useState(false);
  const raw = user?.created_at;
  const created = new Date(Number(raw) ? Number(raw) * (Number(raw) < 1e11 ? 1000 : 1) : raw || NaN);
  const day = d => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const days = 1 + (day(new Date()) - day(created)) / 86400000;
  const name = useJournal(journalKey(user)).nickname || user?.display_name || user?.username;
  return <div className="tide-greeting">
    <time>{new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' })}</time>
    <h1><button type="button" title="碰一碰天气" onClick={() => change(!alternate)}>
      {name && name + '，'}{alternate ? '今天想做点什么？' : messages[scene][0]}
    </button></h1>
    <p>{messages[scene][1]}</p>
    {(days > 0 || completed != null) && <button className="q-days" type="button"
      aria-expanded={detail} onClick={() => setDetail(!detail)}>
      {days > 0 && <span>已陪伴你 <b>{days}</b> 天</span>}
      {completed != null && <span>已完成 <b>{completed}</b> 个任务</span>}
      <span aria-hidden="true">{detail ? '−' : '＋'}</span>
    </button>}
    {detail && <small className="q-detail">{days > 0 && '初见于 ' + created.toLocaleDateString('zh-CN') + ' · '}仅统计当前列表中状态为已完成的任务</small>}
  </div>;
}
