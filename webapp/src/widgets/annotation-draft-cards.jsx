import React from 'react';
import { MessageSquare, Pencil, Trash2 } from 'lucide-react';

export default function AnnotationDraftCards({ entries, editingId, sending, hasUnsavedComment, onEdit, onRemove, previewEvidence = false }) {
  return (
    <ul className="v3-file-annotation-cards" aria-label="待发送批注">
      {entries.map((draft, index) => (
        <li key={draft.id} className="v3-file-annotation-card" data-editing={editingId === draft.id || undefined}>
          <div className="v3-file-annotation-card-header">
            {draft.thumbnail && previewEvidence
              ? <button type="button" className="v3-file-annotation-card-thumbnail"
                  disabled={sending || hasUnsavedComment} title="查看批注截图" aria-label={`查看批注 ${draft.number ?? index + 1} 的截图`}
                  onClick={() => onEdit(draft.id)}><img src={draft.thumbnail} alt="" /></button>
              : draft.thumbnail ? <img className="v3-file-annotation-card-thumbnail" src={draft.thumbnail} alt="" />
              : <span className="v3-file-annotation-card-thumbnail"><MessageSquare size={14} aria-hidden="true" /></span>}
            <span>批注 {draft.number ?? index + 1}</span>
            <div className="v3-file-annotation-card-actions">
              <button type="button" aria-label={`编辑批注 ${draft.number ?? index + 1}`} title="编辑批注"
                disabled={sending || (hasUnsavedComment && editingId !== draft.id)}
                onClick={() => onEdit(draft.id)}><Pencil size={14} aria-hidden="true" /></button>
              <button type="button" aria-label={`删除批注 ${draft.number ?? index + 1}`} title="删除批注"
                disabled={sending}
                onClick={() => onRemove(draft.id)}><Trash2 size={14} aria-hidden="true" /></button>
            </div>
          </div>
          <p title={draft.body}>{draft.body}</p>
        </li>
      ))}
    </ul>
  );
}
