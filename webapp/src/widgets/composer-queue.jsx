import React from 'react';
import { COMPOSER_QUEUE_STORAGE_PREFIX, COMPOSER_RECOVERY_STORAGE_PREFIX } from '../utils/composer-draft-storage';
import { readStorageValue, writeStorageValue, removeStorageValue, storageKeys } from '../utils/storage-access';
import { ArrowDown, ArrowUp, Check, Pencil, X } from 'lucide-react';

const emptyQueue = { items: [], waitFor: null };
const emptyRecovery = { upload: '', failedFiles: [], retry: null };

export function createComposerQueueStore(uid) {
  const key = uid ? COMPOSER_QUEUE_STORAGE_PREFIX + encodeURIComponent(uid) : '';
  const queues = new Map();
  // A file handle belongs to the original draft, even when the message view
  // unmounts. Persist only the names so a reload still prevents a partial send.
  const recovery = new Map();
  const recoveryKey = key && key + '.drafts';
  // A failed send is separate from both a newer draft and the automatic
  // queue. A restored failure always needs an explicit user action.
  const failurePrefix = uid ? COMPOSER_RECOVERY_STORAGE_PREFIX + encodeURIComponent(uid).replaceAll('.', '%2E') + '.' : '';
  const failureKey = topic => failurePrefix + encodeURIComponent(topic);
  let failures = [];
  let closed = false;
  if (key) {
    try {
      for (const [topic, names] of JSON.parse(readStorageValue(recoveryKey, 'sessionStorage') || '[]')) {
        if (typeof topic !== 'string' || !topic || !Array.isArray(names)) continue;
        const failedFiles = names.filter(name => typeof name === 'string')
          .map(name => ({ name, reason: '请重新选择文件' }));
        if (failedFiles.length) recovery.set(topic, { ...emptyRecovery, failedFiles });
      }
    } catch { /* Invalid metadata must not block the other drafts. */ }
    try {
      const stored = JSON.parse(readStorageValue(key, 'sessionStorage') || '[]');
      for (const [topic, queue] of stored) {
        if (!topic || !Array.isArray(queue?.items) || queue.waitFor?.task?.topic_id !== topic) continue;
        // Never automatically retry an interrupted request after a reload.
        const items = queue.items.filter(row => row?.id && row.clientId && typeof row.text === 'string')
          .map(row => row.status === 'sending' ? { ...row, status: 'failed' } : row);
        if (items.length) queues.set(topic, { items, waitFor: queue.waitFor });
      }
    } catch { /* A malformed tab cache must not prevent opening chat. */ }
    for (const storedKey of storageKeys('sessionStorage')) {
      if (!storedKey.startsWith(failurePrefix)) continue;
      try {
        const rows = JSON.parse(readStorageValue(storedKey, 'sessionStorage'));
        if (!Array.isArray(rows)) continue;
        failures.push(...rows.filter(row => typeof row?.topic === 'string' && row.topic
          && failureKey(row.topic) === storedKey && typeof row.clientId === 'string' && row.clientId
          && typeof row.input === 'string' && Array.isArray(row.attachments)
          && Array.isArray(row.mentions) && typeof row.fingerprint === 'string'));
      } catch { /* Leave other topics recoverable. */ }
    }
  }
  const persistFailures = topic => {
    if (!failurePrefix || closed) return;
    const rows = failures.filter(row => row.topic === topic);
    if (!rows.length) removeStorageValue(failureKey(topic), 'sessionStorage');
    else writeStorageValue(failureKey(topic), JSON.stringify(rows), 'sessionStorage');
  };
  const listeners = new Set();
  const read = topic => queues.get(topic) || emptyQueue;
  const readRecovery = topic => recovery.get(topic) || emptyRecovery;
  let unsent = new Set();
  const notify = () => {
    const next = new Set(failures.map(row => row.topic));
    for (const [topic, queue] of queues) {
      if (queue.items.some(row => row.status === 'failed')) next.add(topic);
    }
    for (const [topic, draft] of recovery) {
      if (draft.failedFiles.length || draft.retry?.message) next.add(topic);
    }
    if (next.size !== unsent.size || [...next].some(topic => !unsent.has(topic))) unsent = next;
    listeners.forEach(listener => listener());
  };
  notify();

  return {
    read,
    unsentTopics: () => unsent,
    readRecovery,
    updateRecovery(topic, patch) {
      if (closed || !topic) return;
      const next = { ...readRecovery(topic), ...patch };
      if (next.upload || next.failedFiles.length || next.retry) recovery.set(topic, next);
      else recovery.delete(topic);
      if (recoveryKey && patch.failedFiles) {
        const files = [...recovery].filter(([, draft]) => draft.failedFiles.length)
          .map(([topic, draft]) => [topic, draft.failedFiles.map(item => item.name)]);
        if (files.length) writeStorageValue(recoveryKey, JSON.stringify(files), 'sessionStorage');
        else removeStorageValue(recoveryKey, 'sessionStorage');
      }
      notify();
    },
    failures: () => failures,
    retainFailure(snapshot) {
      if (closed) return;
      failures = [...failures.filter(row => row.clientId !== snapshot.clientId), snapshot];
      persistFailures(snapshot.topic);
      notify();
    },
    dismissFailure(clientId) {
      if (closed) return;
      const dismissed = failures.find(row => row.clientId === clientId);
      if (!dismissed) return;
      failures = failures.filter(row => row.clientId !== clientId);
      persistFailures(dismissed.topic);
      notify();
    },
    clear() {
      if (closed) return;
      if (failurePrefix) {
        for (const storedKey of storageKeys('sessionStorage')) {
          if (storedKey.startsWith(failurePrefix)) removeStorageValue(storedKey, 'sessionStorage');
        }
      }
      failures = [];
      closed = true;
      queues.clear();
      recovery.clear();
      if (recoveryKey) removeStorageValue(recoveryKey, 'sessionStorage');
      if (key) removeStorageValue(key, 'sessionStorage');
      notify();
    },
    update(topic, change) {
      if (closed) return;
      const previous = read(topic);
      const next = change(previous);
      if (next === previous) return;
      if (next.items.length) queues.set(topic, next);
      else queues.delete(topic);
      if (key) {
        if (queues.size) writeStorageValue(key, JSON.stringify([...queues]), 'sessionStorage');
        else removeStorageValue(key, 'sessionStorage');
      }
      notify();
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

export function ComposerRecovery({ recovery, attachmentCount, onRetryFiles, onRemoveFiles, onRetrySend, onDismiss }) {
  const { retry, failedFiles } = recovery;
  const retryable = failedFiles.filter(row => row.file);
  const fileDetails = failedFiles.map(row => `${row.name}：${row.reason.replace(/^上传失败：/, '')}`).join('；');
  return (
    <>
      {retry?.message && (
        <div className="v3-live-input-status v3-attachment-notice v3-live-input-status-error cc-composer-recovery" role="status">
          <span title={retry.reason}>{retry.message}{retry.reason && `（${retry.reason}）`}</span>
          {onRetrySend && <QueueButton label="重新发送" onClick={onRetrySend} />}
          <QueueButton label="关闭发送提醒" icon={X} onClick={onDismiss} />
        </div>
      )}
      {failedFiles.length > 0 && (
        <div className="v3-live-input-status v3-attachment-notice v3-live-input-status-error cc-composer-recovery" role="status">
          <span title={fileDetails}>
            {attachmentCount > 0 && `已添加 ${attachmentCount} 个附件，另有 `}
            {failedFiles.length} 个上传失败。{fileDetails}
          </span>
          {retryable.length > 0 && <QueueButton label="重试上传" onClick={() => onRetryFiles(retryable)} />}
          <QueueButton label="移除失败项" onClick={onRemoveFiles} />
        </div>
      )}
    </>
  );
}

export default function ComposerQueue({ items, allowImmediate, sendDisabled, onSend, onMove, onEdit, onSave, onRemove }) {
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
                    {(allowImmediate || item.status === 'failed') && (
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
