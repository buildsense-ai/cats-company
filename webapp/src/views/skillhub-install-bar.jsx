import React, { useEffect, useState } from 'react';
import { RefreshCw, X } from '../widgets/desktop-icons';
import { Check, Info } from 'lucide-react';

const labels = {
  queued: '等待添加', saving: '正在添加', applying: '正在生效',
  done: '已生效', pending: '等待生效', failed: '添加失败',
};

export default function SkillInstallBar({
  installs, onDismissInstalls, onQueueAdditions, onRetryApply, selectedAgentName,
  definitionReady, installedByID, saving, skillAction, sharingSkill, syncingWorkspace,
}) {
  const [expanded, setExpanded] = useState(false);
  const { items, busy } = installs;
  const done = items.filter(item => item.state === 'done').length;
  const failed = items.filter(item => item.state === 'failed').length;
  const pending = items.filter(item => item.state === 'pending').length;
  const settled = done + failed + pending;
  const allApplied = done === items.length && done > 0 && !busy;
  const disabled = !definitionReady || saving || Boolean(skillAction || sharingSkill || syncingWorkspace);
  useEffect(() => {
    if (!allApplied) return;
    const timer = window.setTimeout(onDismissInstalls, 4000);
    return () => window.clearTimeout(timer);
  }, [allApplied, onDismissInstalls]);
  if (!items.length) return null;
  const Icon = busy ? RefreshCw : allApplied ? Check : Info;
  const message = busy ? `正在为 ${selectedAgentName} 添加能力 · ${settled}/${items.length}`
    : allApplied ? `${selectedAgentName} 已添加 ${done} 项能力，运行环境已应用`
    : [done && `${done} 项已生效`, pending && `${pending} 项已保存，运行环境等待应用`,
      failed && `${failed} 项添加失败`].filter(Boolean).join(' · ');
  return <aside className="cc-skill-install-bar cc-skill-install-progress" aria-label="能力添加进度">
    <div className="cc-skill-bar-row">
      <Icon className={busy ? 'is-spinning' : ''} size={17} aria-hidden="true" />
      <span role="status">{message}{!expanded && failed === 1 && items.length === 1 && <small>{items[0].error}</small>}</span>
      <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? '收起' : '详情'}</button>
      {!busy && <button type="button" aria-label="关闭添加进度" onClick={onDismissInstalls}><X size={16} /></button>}
    </div>
    {busy && <progress max={items.length} value={settled} aria-label="已处理能力数" />}
    {expanded && <ul>
      {items.map(item => <li key={item.skillId}>
        <span>{item.displayName || item.skillId}{item.error && <small>{item.error}</small>}</span>
        {item.state === 'failed' && !installedByID.has(item.skillId)
          ? <button type="button" disabled={disabled} onClick={() => onQueueAdditions([item])}>重试</button>
          : <small>{labels[item.state]}</small>}
      </li>)}
      {pending > 0 && <li><button type="button" disabled={disabled} onClick={onRetryApply}>重试应用配置</button></li>}
    </ul>}
  </aside>;
}
