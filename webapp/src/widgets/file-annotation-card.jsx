import React, { useState } from 'react';
import { Bookmark, ChevronRight } from 'lucide-react';
import { fileAnnotationTargetSummary } from '../utils/file-annotations';

function fileLocation({ kind, target }) {
  if (kind === 'pdf') return `第 ${target.page} 页`;
  if (kind === 'video') return `${Number(target.time_seconds).toFixed(2)}s`;
  if (kind === 'text' || kind === 'cells') return fileAnnotationTargetSummary(kind, target);
  return '';
}

function collapsedLimit(rows) {
  return rows.every(row => row.preview) || rows.every(row => !row.preview) ? 5 : 3;
}

export function AnnotationHeading({ rows = [], hasDetails, expanded, onToggle, children }) {
  const label = <><Bookmark size={13} aria-hidden="true" />{children}</>;
  const canExpand = hasDetails || rows.length > collapsedLimit(rows) || rows.some(row => row.location)
    || (rows.length > 1 && rows.every(row => row.preview));
  if (!canExpand) return <div className="v3-app-annotation-heading">{label}</div>;
  return (
    <button type="button" className="v3-app-annotation-heading v3-app-annotation-toggle" aria-expanded={expanded}
      onClick={event => { event.stopPropagation(); onToggle(); }}>
      {label}
      <ChevronRight size={13} aria-hidden="true" />
    </button>
  );
}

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
    return { note, location: fileLocation(note), preview, others: images.filter(image => image !== preview) };
  });
  return (
    <div className="v3-app-annotation v3-file-annotation v3-annotation-summary" data-contract={doc.contract_version}>
      <AnnotationHeading rows={rows} hasDetails={unassigned.length > 0} expanded={expanded} onToggle={() => setExpanded(value => !value)}>
        文件批注 · <span title={source.name}>{source.name}</span>
        {!single && ` · ${annotations.length} 处`}
      </AnnotationHeading>
      <AnnotationSelections rows={rows} expanded={expanded} renderEvidence={renderEvidence} />
      {expanded && unassigned.length > 0 && <div className="v3-file-annotation-evidence">
        {unassigned.map(image => renderEvidence(image))}
      </div>}
      {supplement && <div className="v3-file-annotation-supplement">{supplement}</div>}
    </div>
  );
}

export function AnnotationSelections({ rows, expanded, renderEvidence }) {
  const single = rows.length === 1;
  const strip = !expanded && !single && rows.every(row => row.preview);
  const visible = expanded ? rows : rows.slice(0, collapsedLimit(rows));
  return (
    <ol className="v3-app-annotation-previews" data-expanded={!strip}
      onClick={event => event.stopPropagation()}>
      {visible.map(({ note, preview, others, location }, index) => {
        const prefix = single ? '' : `第 ${index + 1} 处`;
        return <li key={note.id}>
          {preview && renderEvidence(preview, prefix, others, rows)}
          {!strip && <div className="v3-file-annotation-text">
            <span>{note.body}</span>
            {expanded && location && <div className="v3-file-annotation-position" title={location}>{location}</div>}
          </div>}
        </li>;
      })}
    </ol>
  );
}
