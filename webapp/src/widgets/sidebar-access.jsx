import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, Check, Clock3, LayoutGrid, LoaderCircle, AlertCircle } from 'lucide-react';
import { recentApps } from '../utils/recent-apps';
import './sidebar-access.css';

function ShortcutPanel({ anchor, label, close, focus, onEnter, onLeave, children }) {
  const panel = useRef(null);
  const dismiss = useRef(close);
  dismiss.current = close;
  useLayoutEffect(() => {
    const element = panel.current;
    const position = () => {
      const r = anchor.getBoundingClientRect();
      const edge = anchor.closest('.v3-sidebar')?.getBoundingClientRect().right || r.right;
      const w = element.offsetWidth;
      const h = element.offsetHeight;
      const side = edge + w + 16 <= window.innerWidth;
      const y = side ? r.top : r.bottom + 6 + h < window.innerHeight ? r.bottom + 6 : r.top - h - 6;
      element.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, side ? edge + 6 : r.left)) + 'px';
      element.style.top = Math.max(8, Math.min(window.innerHeight - h - 8, y)) + 'px';
    };
    const outside = e => {
      if (!element.contains(e.target) && !anchor.contains(e.target)) dismiss.current();
    };
    const escape = e => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      dismiss.current();
      anchor.focus({ preventScroll: true });
    };
    position();
    if (focus) element.querySelector('button')?.focus({ preventScroll: true });
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(position) : null;
    observer?.observe(element);
    document.addEventListener('keydown', escape);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      observer?.disconnect();
      document.removeEventListener('keydown', escape);
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, [anchor, focus]);
  return createPortal(
    <section ref={panel} className="cc-shortcut-panel" role="region" aria-label={label}
      onPointerEnter={onEnter} onPointerLeave={onLeave} onKeyDown={e => {
        if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
        e.preventDefault();
        const buttons = [...panel.current.querySelectorAll('button')];
        const offset = e.key === 'ArrowDown' ? 1 : -1;
        buttons[(buttons.indexOf(document.activeElement) + offset + buttons.length) % buttons.length]?.focus();
      }}>
      <strong>{label}</strong>
      {children}
    </section>, document.body);
}

export function RecentAppTrigger({ uid, onOpen, children }) {
  const [panel, setPanel] = useState(null);
  const timer = useRef(null);
  const cancel = () => clearTimeout(timer.current);
  const close = () => { cancel(); setPanel(null); };
  useEffect(() => cancel, []);
  const leave = () => { cancel(); timer.current = setTimeout(close, 180); };
  const show = (anchor, focus) => {
    cancel();
    const items = recentApps(uid);
    if (items.length && anchor.isConnected) setPanel({ anchor, items, focus });
  };
  return <>
    {children({
      onPointerEnter: e => {
        if (e.pointerType !== 'mouse' || !uid) return;
        cancel();
        const anchor = e.currentTarget;
        timer.current = setTimeout(() => show(anchor, false), 260);
      },
      onPointerLeave: leave,
      onClickCapture: close,
      onKeyDown: e => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
          e.preventDefault();
          show(e.currentTarget, true);
        }
      },
    })}
    {panel && <ShortcutPanel {...panel} label="最近使用的应用" close={close} onEnter={cancel} onLeave={leave}>
      {panel.items.map(item => <button type="button" key={item.id} onClick={() => { close(); onOpen(item); }}>
        <LayoutGrid size={16} /><span>{item.title}</span>
      </button>)}
      <button type="button" className="cc-shortcut-all" onClick={() => { close(); onOpen(null); }}>
        查看全部应用 <ArrowRight size={15} />
      </button>
    </ShortcutPanel>}
  </>;
}

const states = {
  running: ['执行中', LoaderCircle], waiting: ['等待中', Clock3],
  completed: ['已完成', Check], failed: ['执行失败', AlertCircle], cancelled: ['已取消', AlertCircle],
};

export function RunningTasks({ items, onSelect }) {
  const [snapshot, setSnapshot] = useState(null);
  const [now, setNow] = useState(Date.now);
  const live = useMemo(() => items.filter(({ status, expires }) =>
    (!expires || expires > Math.max(Date.now(), now)) && ['running', 'waiting'].includes(status.state)), [items, now]);
  const expiry = live.reduce((min, item) => Math.min(min, item.expires || Infinity), Infinity);
  useEffect(() => {
    if (!Number.isFinite(expiry)) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(2147483647, Math.max(0, expiry - Date.now()) + 25));
    return () => clearTimeout(timer);
  }, [expiry, now]);
  const anchor = useRef(null);
  // Hold row order while the user is aiming at a task that just completed.
  const listed = useMemo(() => {
    if (!snapshot) return [];
    const byId = new Map(items.map(row => [row.chat.id, row]));
    const ids = new Set([...snapshot.ids, ...live.map(row => row.chat.id)]);
    return Array.from(ids, id => byId.get(id))
      .filter(row => row && states[row.status.state] && (!row.expires || row.expires > Date.now()));
  }, [snapshot, items, live]);
  if (!live.length && !snapshot) return null;
  const running = live.filter(item => item.status.state === 'running').length;
  const waiting = live.length - running;
  const state = running ? 'running' : waiting ? 'waiting' : null;
  const summary = [
    running && `${states.running[0]} ${running}`,
    waiting && `${states.waiting[0]} ${waiting}`,
  ].filter(Boolean).join('，') || '任务进度';
  return <>
    <button type="button" ref={anchor} className="cc-live-task-trigger" aria-expanded={Boolean(snapshot)}
      aria-label={state ? '任务进度，' + summary : summary} title={summary}
      onClick={e => setSnapshot(snapshot ? null : { ids: live.map(row => row.chat.id), focus: !e.detail })}>
      {state ? <>
        {states[state][0]}
        <span className="cc-live-task-count" data-state={state}>{running || waiting}</span>
      </> : '任务进度'}
    </button>
    {snapshot && <ShortcutPanel anchor={anchor.current} label="任务进度" focus={snapshot.focus} close={() => setSnapshot(null)}>
      {!listed.length && <p>没有进行中的任务</p>}
      {listed.map(({ chat, status }) => {
        const [label, Icon] = states[status.state];
        return <button type="button" key={chat.id} onClick={() => { setSnapshot(null); onSelect(chat); }}>
          <Icon key={status.state} className={'cc-live-' + status.state} size={16} />
          <span>{chat.name}{status.summary && <small>{status.summary}</small>}</span>
          <small>{label}</small>
        </button>;
      })}
    </ShortcutPanel>}
  </>;
}
