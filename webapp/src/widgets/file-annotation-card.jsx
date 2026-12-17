import React, { useState } from 'react';
import { Bookmark } from 'lucide-react';
import { fileAnnotationTargetSummary } from '../utils/file-annotations';

const labels = { image: '图片区域', video: '视频帧', pdf: 'PDF 页面', html: '网页区域', text: '文本', code: '代码', cells: '单元格' };

export default function FileAnnotationCard({ doc, evidence, renderEvidence }) {
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? doc.annotations : doc.annotations.slice(0, 3);
  const screenshots = id => {
    const images = evidence.filter(block => (block.payload.annotation_id || null) === id);
    return images.length > 0 && <div className="v3-file-annotation-evidence">{images.map(renderEvidence)}</div>;
  };
  return (
    <div className="v3-gateway-annotation-card" data-contract={doc.contract_version}>
      <div className="v3-gateway-annotation-head">
        <span className="v3-gateway-annotation-title"><Bookmark size={14} aria-hidden="true" />文件批注 · {doc.source.name}</span>
        {doc.annotations.length > 3 && <button type="button" className="v3-gateway-annotation-toggle"
          aria-expanded={expanded} onClick={() => setExpanded(current => !current)}>
          {expanded ? '收起' : `全部 ${doc.annotations.length} 条`}
        </button>}
      </div>
      <ul className="v3-gateway-annotation-list">
        {visible.map(annotation => <li key={annotation.id} className="v3-gateway-annotation-item">
          <span className="v3-gateway-annotation-kind">{labels[annotation.kind]}</span>
          <div className="v3-gateway-annotation-copy">
            <em>{fileAnnotationTargetSummary(annotation.kind, annotation.target)}</em>
            <span>{annotation.body}</span>
            {screenshots(annotation.id)}
          </div>
        </li>)}
      </ul>
      {screenshots(null)}
      {doc.supplement && <div className="v3-file-annotation-supplement">{doc.supplement}</div>}
    </div>
  );
}
