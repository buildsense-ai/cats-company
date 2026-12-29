import React, { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Cat, Check, ChevronDown, Monitor, Plus } from 'lucide-react';
import { taskAgentName } from '../utils/empty-task-greeting';
import { TideCat } from './tide-cat';
import { TideQuickAccounts } from './tide-quick-accounts';

const key = agent => String(agent?.uid || agent?.id || '');

export default function TideAgentPicker({ model, agents = [], selected, loading, choose, newTask, disabled }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef(null);
  const panel = useRef(null);
  const name = selected ? taskAgentName(selected) : model.name || '选择机器人';
  function close() {
    setOpen(false);
    anchor.current?.focus();
  }
  useLayoutEffect(() => {
    if (!open) return;
    const box = panel.current;
    function position() {
      const rect = anchor.current.getBoundingClientRect();
      const above = rect.top > window.innerHeight - rect.bottom;
      const space = above ? rect.top : window.innerHeight - rect.bottom;
      box.style.maxHeight = Math.max(0, space - 18) + 'px';
      box.style.left = Math.max(10, Math.min(rect.left, window.innerWidth - box.offsetWidth - 10)) + 'px';
      box.style.top = (above ? rect.top - box.offsetHeight - 8 : rect.bottom + 8) + 'px';
    }
    function outside(event) {
      if (!anchor.current?.contains(event.target) && !box.contains(event.target)) setOpen(false);
    }
    position();
    (box.querySelector('[aria-pressed=true]:enabled') || box.querySelector('button:enabled'))?.focus();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(position) : null;
    observer?.observe(box);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      observer?.disconnect();
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, [open]);

  return <>
    <button type="button" ref={anchor} className="tide-device" title={name}
      aria-label={'切换机器人，当前' + name} aria-expanded={open} aria-haspopup="dialog"
      onClick={() => setOpen(!open)}>
      {model.assistantPicture ? <img width="19" height="19" className="q-agent-icon" src={model.assistantPicture} alt=""/> : <TideCat/>}
      <span>{name}</span><ChevronDown size={13}/>
    </button>
    {open && createPortal(<div className="tide-agent-popup" role="dialog" aria-label="机器人与设备" ref={panel}
      onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } }}>
      <small>{newTask ? '切换机器人将开启新任务' : '选择任务机器人'}</small>
      {loading && !agents.length && <small role="status">正在读取机器人…</small>}
      <div className="tide-agent-choices">
        {agents.map(agent => {
          const active = key(selected) === key(agent);
          return <button key={key(agent)} type="button" disabled={disabled || !choose}
            aria-pressed={active} onClick={() => { close(); if (!active) choose(agent); }}>
            <Cat size={16}/><span>{taskAgentName(agent)}</span>{active && <Check size={16}/>}
          </button>;
        })}
      </div>
      {!agents.length && !loading && <button type="button" onClick={() => {
        close(); window.dispatchEvent(new Event('cc:open-add-assistant'));
      }}><Plus size={16}/>添加助手</button>}
      <button type="button" className="tide-agent-devices" onClick={() => { close(); model.device(); }}>
        <Monitor size={16}/>设备管理
      </button>
      {model.accountPicker && <TideQuickAccounts key={model.accountPicker.user.uid} {...model.accountPicker} compact close={close}/>}
    </div>, document.body)}
  </>;
}
