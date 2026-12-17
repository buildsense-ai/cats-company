import React, { useState } from 'react';
import { Bookmark, ChevronRight } from 'lucide-react';
import { fileAnnotationTargetSummary } from '../utils/file-annotations';

export default function FileAnnotationCard({ doc, evidence, renderEvidence }) {
  const [expanded, setExpanded] = useState(false);
  const { annotations, source, supplement } = doc;
  const single = annotations.length === 1;
  // Only a single selection can safely own legacy screenshots without an ID.
  const pairs = new Map(annotations.map(note => [note.id, []]));
  const unassigned = [];
  for (const block of evidence) {
    const id = block.payload.annotation_id || (single ? annotations[0].id : null);
    (pairs.get(id) || unassigned).push(block);
  }
  const rows = annotations.map(note => {
    const images = pairs.get(note.id);
    const preview = images.find(image => image.payload.name === 'file-crop.jpg') || images[0];
    return { note, preview, others: images.filter(image => image !== preview) };
  });
  return (
    <div className="v3-app-annotation v3-file-annotation v3-annotation-summary" data-contract={doc.contract_version}>
      <button type="button" className="v3-app-annotation-toggle" aria-expanded={expanded}
        onClick={event => {
          event.stopPropagation();
          setExpanded(value => !value);
        }}>
        <Bookmark size={13} aria-hidden="true" />
        文件批注 · <span title={source.name}>{source.name}</span>
        {!single && ` · ${annotations.length} 处`}
        <ChevronRight size={13} aria-hidden="true" />
      </button>
      <AnnotationSelections rows={rows} expanded={expanded} renderEvidence={renderEvidence}
        positionOf={fileAnnotationTargetSummary} />
      {expanded && unassigned.length > 0 && <div className="v3-file-annotation-evidence">
        {unassigned.map(image => renderEvidence(image))}
      </div>}
      {supplement && <div className="v3-file-annotation-supplement">{supplement}</div>}
    </div>
  );
}

export function AnnotationSelections({ rows, expanded, renderEvidence, positionOf }) {
  const single = rows.length === 1;
  const strip = !expanded && !single && rows.every(row => row.preview);
  const visible = expanded ? rows : rows.slice(0, strip || rows.every(row => !row.preview) ? 5 : 3);
  return (
    <ol className="v3-app-annotation-previews" data-expanded={!strip}
      onClick={event => event.stopPropagation()}>
      {visible.map(({ note, preview, others }, index) => {
        const prefix = single ? '' : `第 ${index + 1} 处`;
        const position = positionOf(note.kind, note.target);
        return <li key={note.id}>
          {preview && renderEvidence(preview, prefix)}
          {!strip && <div className="v3-file-annotation-text">
            <span>{note.body}</span>
            {expanded && <div className="v3-file-annotation-position">
              <span title={position}>{position}</span>
              {others.map(image => renderEvidence(image, prefix, true))}
            </div>}
          </div>}
        </li>;
      })}
    </ol>
  );
}
