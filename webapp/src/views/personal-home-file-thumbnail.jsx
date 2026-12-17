import React from 'react';
import { FileCode2, FileSpreadsheet, Presentation } from 'lucide-react';
import useFileThumbnail from '../widgets/use-file-thumbnail';

export default function PersonalHomeFileThumbnail({ Icon, thumbnail, descriptor, showFilePreview, cacheKey }) {
  const { surface, image, preview, onImageError } = useFileThumbnail({ thumbnail, descriptor, showFilePreview, cacheKey });

  const format = /^[a-z0-9]{1,6}$/i.test(descriptor?.ext || '') ? descriptor.ext.toUpperCase() : '';
  const FileIcon = descriptor?.isSpreadsheet ? FileSpreadsheet
    : descriptor?.officeFamily === 'pptx' ? Presentation
      : descriptor?.isHtml ? FileCode2 : Icon;
  return <span className="cc-personal-item-thumbnail" ref={surface} aria-hidden="true">
    {image ? <img loading="lazy" referrerPolicy="no-referrer" src={image} alt="" onError={onImageError} />
      : preview ? <img className="cc-personal-file-preview-thumb" src={preview} alt="" />
        : <span className="cc-personal-item-icon">
          <FileIcon size={21} />
          {showFilePreview && format && <span>{format}</span>}
        </span>}
  </span>;
}
