import { createPortal } from 'react-dom';
import React, { useEffect, useRef, useState } from 'react';
import { MonitorSmartphone, PenTool, Settings, Wallet } from 'lucide-react';
import ChristmasGift from './christmas-gift';
import { TaskCalendar } from './tide-greeting';
import Avatar from './avatar';

export default function TideAccount({ api, tasks, agent, user, avatar, triggerRef, onHome, onSettings, onAccount, onStudio, onDevices, active }) {
  const [annual, setAnnual] = useState(false);
  const [peek, setPeek] = useState(false);
  const [touch, setTouch] = useState(false);
  const [hint, setHint] = useState(null);
  function describe(e,label) {
    const r = e.currentTarget.getBoundingClientRect();
    setHint({label,left:r.right+10,top:r.top+r.height/2});
  }
  const timer = useRef();
  const host = useRef();
  const entries = [[PenTool,'创作空间',onStudio], [Settings,'设置',onSettings],
    [Wallet,'账户中心',onAccount], [MonitorSmartphone,'账号与设备',onDevices]];
  function reveal(value, delay = 0) {
    clearTimeout(timer.current);
    if (!value) setHint(null);
    if (delay) timer.current = setTimeout(() => setPeek(value), delay);
    else setPeek(value);
  }
  useEffect(() => {
    const outside = e => { if (!host.current.contains(e.target)) reveal(false); };
    document.addEventListener('pointerdown', outside);
    return () => {
      clearTimeout(timer.current);
      document.removeEventListener('pointerdown', outside);
    };
  }, []);
  return <>
  <button type="button" className="snow-launch" aria-label="年度报告" title="年度报告 · 自动使用已完成任务的标题、时间和摘要生成" disabled={!tasks}
    onClick={()=>{reveal(false);setAnnual(true)}}><ChristmasGift/></button>
  {annual && <TaskCalendar key={user.uid} annual owner={user.uid} api={api} uid={agent?.uid||agent?.id} name={user.display_name||user.username}
    tasks={tasks||[]} scene="night" close={()=>setAnnual(false)}/>}
  <div className="tide-account" ref={host} data-peek={peek} data-touch={touch}
    onPointerEnter={e => { if (e.pointerType === 'mouse') { setTouch(false); reveal(true, 110); } }}
    onPointerLeave={e => { if (e.pointerType === 'mouse' && !host.current.querySelector(':focus-visible')) reveal(false, 260); }}
    onBlur={e => { if (!host.current.contains(e.relatedTarget)) reveal(false); }}
    onKeyDown={e => {
      if (e.key === 'Escape' && peek) { e.stopPropagation(); triggerRef.current.focus(); reveal(false); }
      if (['ArrowUp','ArrowDown'].includes(e.key)) {
        e.preventDefault();
        reveal(true);
        const buttons = [...host.current.querySelectorAll('.tide-shortcuts button'), triggerRef.current];
        const i = buttons.indexOf(e.target);
        requestAnimationFrame(() => buttons[(i + (e.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length]?.focus());
      }
    }}>
    <button type="button" ref={triggerRef} className="v3-profile-footer" aria-label={touch && !peek ? '个人菜单' : '我的主页'}
      aria-current={active ? 'page' : undefined} aria-expanded={peek}
      onFocus={e => { if (e.target.matches(':focus-visible')) reveal(true); }}
      onPointerDown={e => setTouch(e.pointerType !== 'mouse')}
      onClick={() => { if (touch && !peek) return reveal(true); reveal(false); onHome(); }}>
      <Avatar name={user.display_name || user.username} src={avatar || user.avatar_url} size={34} identityFallback />
    </button>
    <div className="tide-shortcuts" role="group" aria-label="个人菜单" aria-hidden={!peek}>
      {entries.map(([Icon,label,run],i) =>
        <button key={label} type="button" aria-label={label} tabIndex={peek ? 0 : -1} style={{'--delay':(3-i)*35+'ms'}}
          onPointerEnter={e=>describe(e,label)} onFocus={e=>describe(e,label)}
          onPointerLeave={()=>setHint(null)} onBlur={()=>setHint(null)}
          onClick={() => { reveal(false); run(); }}><Icon size={18} strokeWidth={1.6}/>{touch && <span>{label}</span>}</button>)}
      {touch && <button type="button" tabIndex={peek ? 0 : -1} onClick={() => { reveal(false); onHome(); }}>我的主页</button>}
    </div>
    {peek && !touch && hint && createPortal(<div className="tide-menu-tip" role="tooltip"
      style={{left:hint.left,top:hint.top}}>{hint.label}</div>,document.body)}
  </div></>;
}
