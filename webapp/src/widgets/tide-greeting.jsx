import { AnnualEntry } from './annual-entry';
import { TideYear } from './tide-year';
import { dismissTideDialog } from '../utils/tide-dismiss';
import { journalKey, useJournal } from './tide-journal';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import React, { useState, useRef, useEffect } from 'react';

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

export function TideGreeting({ api, agent, user, scene, openTask, completedTasks }) {
  const completed = completedTasks?.length;
  const [alternateScene, change] = useState(null);
  const alternate = alternateScene === scene;
  useEffect(() => change(null), [scene]);
  const [detail, setDetail] = useState(false);
  const raw = user?.created_at;
  const created = new Date(Number(raw) ? Number(raw) * (Number(raw) < 1e11 ? 1000 : 1) : raw || NaN);
  const day = d => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const days = 1 + (day(new Date()) - day(created)) / 86400000;
  const name = useJournal(journalKey(user)).nickname || user?.display_name || user?.username;
  return <div className="tide-greeting">
    <time>{new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' })}</time>
    <h1><button type="button" title="碰一碰天气" onClick={() => change(alternate ? null : scene)}>
      <span className="q-greeting-line" key={scene + alternate}>{name && name + '，'}{alternate ? '今天想做点什么？' : messages[scene][0]}</span>
    </button></h1>
    <p key={scene}>{messages[scene][1]}</p>
    {(days > 0 || completed != null) && <button className="q-days" type="button"
      aria-expanded={detail} onClick={() => setDetail(!detail)}>
      {days > 0 && <span>已陪伴你 <b>{days}</b> 天</span>}
      {completed != null && <span>已完成 <b>{completed}</b> 个任务</span>}
      <span aria-hidden="true">{detail ? '−' : '＋'}</span>
    </button>}
    {detail && <TaskCalendar owner={user?.uid || user?.id} key={user?.uid || user?.id} api={api} uid={agent?.uid || agent?.id} name={name} scene={scene} openTask={openTask} tasks={completedTasks || []} ready={completed != null} created={days > 0 ? created : null} close={() => setDetail(false)} />}
  </div>;
}

function CalendarSea({ night, moment }) {
  return <svg className="q-sea" aria-hidden="true" viewBox="0 0 320 165" preserveAspectRatio="none">
    {night ? <>
      <path fill="#fff6d4" d="M240 24a24 24 0 1 0 26 34 27 27 0 0 1-26-34"/>
      {[[41,52],[83,77],[145,42],[184,62],[209,21],[274,13],[297,69]].map(([x,y]) =>
        <path key={x} transform={'translate(' + x + ' ' + y + ')'} fill="#fff7d9" d="M0 -4Q0 0 3 0Q0 0 0 4Q0 0 -3 0Q0 0 0 -4"/>)}
    </> : <>
      <svg x="209" y="22" width="62" height="62" viewBox="0 0 62 62"><circle cx="31" cy="31" r="29" fill="#fffcdd"/></svg>
      {!moment && <path fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round"
        d="M150 64q5 -1 8 3q2 -6 8 -7m7 -9q5 -1 7 2q1 -4 6 -5m-1 23q4 -1 6 2q1 -4 5 -5"/>}
    </>}
    <path fill="currentColor" opacity=".13" d="M0 96Q55 90 120 98T320 92V165H0Z"/>
    <path fill="currentColor" opacity=".19" d="M0 101Q66 113 158 101T320 108V165H0Z"/>
    <path fill="currentColor" opacity=".26" d="M0 118Q58 105 169 117T320 107V165H0Z"/>
    <path fill="none" stroke="#fffade" opacity=".8" strokeLinecap="round" d="M223 98h29m-24 4h31m-38 5h27m-13 5h18m-30 5h16m-4 8h12m-18 6h6"/>
    {moment === 'hundred' && <g transform="translate(154 18)">
      <path d="M12 38l4 10h8l4-10" stroke="currentColor" fill="none"/>
      <path fill="#bc6c52" d="M16 47h8l-1 6h-6Z"/>
      <path fill="#e79472" d="M12 40C4 31 0 26 0 19a20 19 0 0 1 40 0q0 9-12 21Z"/>
      <path fill="#fff1cc" d="M14 40Q-1 6 20 0q21 6 6 40Z"/>
      <path fill="#e79472" d="M18 40Q12 7 20 0q8 7 2 40Z"/>
    </g>}
    {moment === 'hello' && <g transform="translate(250 68)">
      <path fill="currentColor" d="M-13 53Q10 32 35 40L70 23v30Z"/>
      <path fill="#fff8e7" d="M4 11h12l5 34H0Z"/>
      <path fill="#b65d42" d="M3 19h14l1 7H2ZM0 6 10 -2 20 6Z"/>
      <path fill="#ffdc7d" stroke="currentColor" strokeWidth="2" d="M5 6h10v6H5Z"/>
      <path fill="#ffe6ac" opacity=".52" d="M4 7 -60 -2v19L4 11Z"/>
    </g>}
    {moment === 'earliest' && <g transform="translate(151 32)">
      <path fill="none" stroke="currentColor" strokeDasharray="3 4" d="M-9 42q26 -8 6 -12q-12 3 16 -9"/>
      <path fill="#e98c65" d="M0 11 45 0 20 32 15 18Z"/>
      <path fill="#fff6df" d="M0 11 45 0 15 18Z"/>
      <path fill="#ad563e" d="M15 18 45 0 18 22 14 28Z"/>
    </g>}
    <g transform="translate(42 5)">
      <path fill="#ffffef" d="M108 85l-1 26H94q9-12 14-26m2 6v20h9z"/>
      <path fill="currentColor" d="M91 113h31l-5 4H96z"/>
      <path fill="none" stroke="#fff" opacity=".55" d="M73 120h45m-19 4h8m26 12h27m-138-8h34m226-11h22"/>
    </g>
  </svg>;
}

export function TaskCalendar({ annual=false, owner, api, uid, name, tasks, ready, created, close, scene, openTask }) {
  const [report, setReport] = useState(annual);
  const latest = tasks.reduce((last, task) => task.at > last && task.at <= Date.now() ? task.at : last, 0);
  const ref = useRef(null);
  const [selected, select] = useState(() => new Date(latest || Date.now()));
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const year = selected.getFullYear();
  const month = selected.getMonth();
  const day = selected.getDate();
  const start = new Date(year, month, 1);
  const total = new Date(year, month + 1, 0).getDate();
  const today = new Date();
  const moments = [];
  if (created) {
    moments.push({ id:'hello', label:'初见', date:created });
    const hundred = new Date(created.getFullYear(), created.getMonth(), created.getDate() + 99);
    if (hundred <= today) moments.push({ id:'hundred', label:'陪伴第 100 天', date:hundred });
  }
  const earliest = tasks.reduce((at, t) => t.at > 0 && t.at <= today && t.at < at ? t.at : at, Infinity);
  if (Number.isFinite(earliest)) {
    moments.push({ id:'earliest', label:'最早可见的完成记录', date:new Date(earliest) });
  }
  const momentsOn = date => moments.filter(item => item.date.toDateString() === date.toDateString());
  const current = momentsOn(selected);
  const byDay = new Map();
  let missing = 0;
  for (const task of tasks) {
    if (!(task.at > 0)) { missing++; continue; }
    const date = new Date(task.at);
    if (date.getFullYear() !== year || date.getMonth() !== month) continue;
    const key = date.getDate();
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key).push(task);
  }
  const entries = (byDay.get(day) || []).sort((a,b) => b.at - a.at);
  function shift(delta) {
    const next = new Date(year, month + delta, 1);
    const activeDays = tasks.filter(t => t.at > 0 && t.at <= Date.now()).map(t => new Date(t.at)).filter(d =>
      d.getMonth() === next.getMonth() && d.getFullYear() === next.getFullYear());
    select(activeDays.length ? new Date(Math.max(...activeDays)) : next);
  }
  const dismiss = () => dismissTideDialog(ref.current, close);
  return createPortal(<dialog className={report===true ? "snow-annual" : "q-calendar"} ref={ref} aria-label={report ? "年度报告" : "陪伴日历"}
    onCancel={e => { e.preventDefault(); dismiss(); }} onClick={e => { if (e.target === ref.current) dismiss(); }}>
    {report===true ? <AnnualEntry uid={uid} api={api} owner={owner} year={year} tasks={tasks}
      back={close}
      classic={()=>setReport('classic')}/> : report ? <TideYear key={uid} api={api} uid={uid} name={name} tasks={tasks} year={year} created={created} dismiss={dismiss}
      back={date => {
        if (date) select(date);
        setReport(false);

      }} /> : <section className="q-spread">
      <div className="q-page">
        <div className="q-dateline">
          <CalendarSea night={scene === 'night'} moment={current[0]?.id} />
          <span>陪伴日历</span>
          <div key={selected.toDateString()}><strong>{String(day).padStart(2, '0')}</strong>
            <span>{month + 1} 月<br/>{selected.toLocaleDateString('zh-CN', {weekday:'long'})}</span>
          </div>
        </div>
        <div className="q-records" aria-live="polite" key={selected.toDateString()}>
          {current.map(item => <span className="q-moment" key={item.id}>✦ {item.label}</span>)}
          <b>{entries.length ? '这一天完成了 ' + entries.length + ' 个任务' : '暂无完成记录'}</b>
          {entries.map(t => <button type="button" key={t.id} onClick={() => { close(); openTask(t.id); }}>
            <time>{new Date(t.at).toLocaleTimeString('zh-CN', {hour:'2-digit',minute:'2-digit'})}</time>
            <span>{t.name}</span><ChevronRight size={14}/>
          </button>)}
          {!entries.length && latest && <button className="q-return" type="button" onClick={() => select(new Date(latest))}>
            回到最近完成的那天 <ChevronRight size={14}/></button>}
        </div>
        {moments.length > 0 && <div className="q-keepsakes">
          {moments.map(item => <button key={item.id} type="button"
            title={item.label + ' · ' + item.date.toLocaleDateString('zh-CN')}
            aria-pressed={current.includes(item)} onClick={() => select(item.date)}>
            <span>{item.label}</span><time>{item.date.toLocaleDateString('zh-CN')}</time>
          </button>)}
        </div>}
      </div>
      <div className="q-dates">
        <header>
          <b>{year} 年 {month + 1} 月</b>
          <button type="button" aria-label="上个月" onClick={() => shift(-1)}><ChevronLeft size={16} /></button>
          <button type="button" onClick={() => select(today)}>今天</button>
          <button type="button" aria-label="下个月" disabled={month === today.getMonth() && year === today.getFullYear()}
            onClick={() => shift(1)}><ChevronRight size={16} /></button>
          <button type="button" className="q-close" aria-label="关闭" onClick={dismiss}><X size={17} /></button>
        </header>
        <div className="q-month" key={year * 12 + month}>
          {Array.from('一二三四五六日', d => <small key={d}>{d}</small>)}
          {Array.from({ length: total }, (_, i) => {
            const n = i + 1;
            const date = new Date(year, month, n);
            const count = byDay.get(n)?.length || 0;
            const occasion = momentsOn(date).map(item => item.label).join('、');
            return <button type="button" key={n} disabled={date > today}
              style={i ? undefined : { gridColumnStart: (start.getDay() + 6) % 7 + 1 }}
              title={occasion || undefined} data-moment={occasion || undefined}
              aria-label={n + '日，完成 ' + count + ' 个任务' + (occasion && '，' + occasion)} aria-pressed={day === n}
              aria-current={date.toDateString() === today.toDateString() ? "date" : undefined} data-active={count > 0 || undefined} onClick={() => select(date)}>{n}</button>;
          })}
        </div>
        <footer>
          <span>本月有 {byDay.size} 天完成了任务</span>
          <details><summary>统计说明</summary>
            <p>仅统计当前列表中已完成的任务，按状态更新时间显示。{missing > 0 && '另有 ' + missing + ' 个任务缺少日期。'}</p>
          </details>
        </footer>
      </div>
    </section>}
  </dialog>, document.body);
}
