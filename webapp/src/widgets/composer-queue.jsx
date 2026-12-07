import React from 'react';
import { ArrowDown, ArrowUp, Check, Pencil, X } from 'lucide-react';

const emptyQueue = { items: [], waitFor: null };

export function createComposerQueueStore() {
  const queues = new Map();
  const listeners = new Set();
  const read = topic => queues.get(topic) || emptyQueue;

  return {
    read,
    update(topic, change) {
      const previous = read(topic);
      const next = change(previous);
      if (next === previous) return;
      if (next.items.length) queues.set(topic, next);
      else queues.delete(topic);
      listeners.forEach(listener => listener());
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function QueueButton({ label, icon: Icon, onClick, disabled }) {
  return (
    <button type="button" className="v3-composer-queue-action" aria-label={label} title={label}
      disabled={disabled} onClick={onClick}>
      {Icon ? <Icon size={15} aria-hidden="true" /> : label}
    </button>
  );
}

export default function ComposerQueue({ items, agentWorking, sendDisabled, onSend, onMove, onEdit, onSave, onRemove }) {
  if (!items.length) return null;
  const sending = items.some(item => item.status === 'sending');
  return (
    <ol className="v3-composer-queue" aria-label="待发送消息">
      {items.map((item, index) => {
        const editing = item.editText !== undefined;
        return (
          <li key={item.id} className="v3-composer-queue-row">
            {editing ? (
              <>
                <textarea className="v3-composer-queue-edit" aria-label="编辑待发消息" rows={2} autoFocus
                  value={item.editText} onChange={event => onEdit(item.id, event.target.value)}
                  onKeyDown={event => {
                    if (event.nativeEvent.isComposing) return;
                    if (event.key === 'Escape') onEdit(item.id, undefined);
                    if (event.key === 'Enter' && !event.shiftKey) {
                      event.preventDefault();
                      onSave(item.id);
                    }
                  }} />
                <QueueButton label="保存编辑" icon={Check} disabled={!item.editText.trim()} onClick={() => onSave(item.id)} />
                <QueueButton label="取消编辑" icon={X} onClick={() => onEdit(item.id, undefined)} />
              </>
            ) : (
              <>
                <span className="v3-composer-queue-text" title={item.text}>{item.text}</span>
                {item.status === 'sending' ? <span className="v3-composer-queue-status" role="status">发送中…</span> : (
                  <>
                    <QueueButton label="上移" icon={ArrowUp} disabled={sending || index === 0} onClick={() => onMove(item.id, -1)} />
                    <QueueButton label="下移" icon={ArrowDown} disabled={sending || index === items.length - 1} onClick={() => onMove(item.id, 1)} />
                    {(agentWorking || item.status === 'failed') && (
                      <QueueButton label={item.status === 'failed' ? '重试发送' : '立即发送'} disabled={sendDisabled || sending} onClick={() => onSend(item.id)} />
                    )}
                    <QueueButton label="编辑" icon={Pencil} onClick={() => onEdit(item.id, item.text)} />
                    <QueueButton label="移除" icon={X} onClick={() => onRemove(item.id)} />
                  </>
                )}
              </>
            )}
          </li>
        );
      })}
    </ol>
  );
}
