import React, { useLayoutEffect, useRef, useState } from 'react';
import { MessageSquare, Pencil, Trash2, X } from 'lucide-react';
import { animateAnnotationArrival, revealAnnotationCard } from '../utils/annotation-arrival';
import { useAnnotationHighlight } from './annotation-highlight';

function DraftCard({ draft, number, highlighted, link, editingId, sending, hasUnsavedComment, onEdit, onRemove, onLocate, previewEvidence }) {
  const card = useRef(null);
  const actionRef = useRef(null);
  const dialog = useRef(null);
  const [preview, setPreview] = useState(null);
  useLayoutEffect(() => animateAnnotationArrival(card.current, draft.arrival), [draft.arrival]);
  useLayoutEffect(() => () => link?.clear(draft.id), [link, draft.id]);
  useLayoutEffect(() => {
    if (editingId === draft.id) revealAnnotationCard(card.current);
  }, [editingId, draft.id]);
  useLayoutEffect(() => {
    if (preview != null) dialog.current.showModal();
  }, [preview]);

  const disabled = sending || hasUnsavedComment;
  const locate = () => {
    if (disabled) return;
    if (!onLocate) {
      if (previewEvidence) onEdit(draft.id);
      return;
    }
    const reason = onLocate(draft.id);
    if (reason) setPreview(reason);
    else actionRef.current?.focus({ preventScroll: true });
  };
  const action = onLocate ? `定位批注 ${number}` : draft.thumbnail
    ? '应用无法直接定位，查看原截图' : '应用无法直接定位，编辑批注';
  return (
    <li ref={card} className="v3-file-annotation-card" data-editing={editingId === draft.id || undefined}
      data-highlighted={highlighted || undefined} {...link?.handlers(draft.id, draft.id)}
      onClick={event => {
        if (!event.target.closest('button, dialog')) locate();
      }}>
      <div className="v3-file-annotation-card-header">
        {draft.thumbnail && (previewEvidence || onLocate)
          ? <button type="button" className="v3-file-annotation-card-thumbnail"
              disabled={disabled} title="查看批注截图" aria-label={`查看批注 ${number} 的截图`}
              onClick={() => previewEvidence ? onEdit(draft.id) : setPreview('')}><img src={draft.thumbnail} alt="" /></button>
          : draft.thumbnail ? <img className="v3-file-annotation-card-thumbnail" src={draft.thumbnail} alt="" />
          : <span className="v3-file-annotation-card-thumbnail"><MessageSquare size={14} aria-hidden="true" /></span>}
        <span>批注 {number}</span>
        <div className="v3-file-annotation-card-actions">
          <button type="button" aria-label={`编辑批注 ${number}`} title="编辑批注"
            disabled={sending || (hasUnsavedComment && editingId !== draft.id)}
            onClick={() => onEdit(draft.id)}><Pencil size={14} aria-hidden="true" /></button>
          <button type="button" aria-label={`删除批注 ${number}`} title="删除批注"
            disabled={sending}
            onClick={() => onRemove(draft.id)}><Trash2 size={14} aria-hidden="true" /></button>
        </div>
      </div>
      <p title={draft.body}>{onLocate || previewEvidence
        ? <button ref={actionRef} type="button" className="v3-file-annotation-card-locate"
            title={action} aria-label={action} aria-description={draft.body}
            disabled={disabled} onClick={locate}>{draft.body}</button>
        : draft.body}</p>
      {preview != null && <dialog ref={dialog} className="file-annotation-snapshot"
        aria-label={`批注 ${number} 的原选区`} onClose={() => setPreview(null)}
        onKeyDown={event => event.stopPropagation()}>
        <header>批注 {number} · 原选区
          <button type="button" aria-label="关闭" onClick={() => dialog.current.close()}><X size={16} /></button>
        </header>
        {preview && <div role="status">{preview}</div>}
        {draft.thumbnail && <img src={draft.thumbnail} alt={`批注 ${number} 的选区截图`} />}
      </dialog>}
    </li>
  );
}

export default function AnnotationDraftCards({ entries, link, ...props }) {
  const highlighted = useAnnotationHighlight(link);
  return (
    <ul className="v3-file-annotation-cards" aria-label="待发送批注">
      {entries.map((draft, index) => (
        <DraftCard key={draft.id} {...props} link={link} draft={draft} number={draft.number ?? index + 1}
          highlighted={highlighted === draft.id} />
      ))}
    </ul>
  );
}
