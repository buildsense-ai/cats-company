import React, { useEffect, useRef, useState } from 'react';
import { FileCode2, FileSpreadsheet, Presentation } from 'lucide-react';
import { getAuthRevision } from '../auth-session';

const thumbnails = new Map();
const thumbnailCacheLimit = 72;

window.addEventListener('cc:auth-changed', () => thumbnails.clear());

export default function PersonalHomeFileThumbnail({ Icon, thumbnail, descriptor, showFilePreview, cacheKey }) {
  const [imageFailed, setImageFailed] = useState(false);
  const [visible, setVisible] = useState(false);
  const [preview, setPreview] = useState(() => showFilePreview && cacheKey ? thumbnails.get(cacheKey) || '' : '');
  const surface = useRef(null);
  const descriptorRef = useRef(descriptor);
  descriptorRef.current = descriptor;
  const image = imageFailed ? '' : (thumbnail || (descriptor?.canPreview && descriptor.isImage ? descriptor.url : ''));
  const needsPreview = Boolean(!image && !preview && showFilePreview && descriptor?.canPreview && !descriptor.isImage);

  useEffect(() => {
    if (!needsPreview || visible || !surface.current) return;
    if (typeof IntersectionObserver !== 'function') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      setVisible(true);
      observer.disconnect();
    }, { rootMargin: '32px' });
    observer.observe(surface.current);
    return () => observer.disconnect();
  }, [needsPreview, visible]);

  useEffect(() => {
    if (!needsPreview || !visible) return;
    const controller = new AbortController();
    const { signal } = controller;
    const file = descriptorRef.current;
    const authRevision = getAuthRevision();
    import('./personal-home-thumbnail-renderer')
      .then(({ queueFileThumbnail }) => queueFileThumbnail(file, signal))
      .then(bitmap => {
        if (signal.aborted || !bitmap || authRevision !== getAuthRevision()) return;
        if (cacheKey) {
          thumbnails.delete(cacheKey);
          thumbnails.set(cacheKey, bitmap);
          if (thumbnails.size > thumbnailCacheLimit) thumbnails.delete(thumbnails.keys().next().value);
        }
        setPreview(bitmap);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [cacheKey, needsPreview, visible]);

  const format = /^[a-z0-9]{1,6}$/i.test(descriptor?.ext || '') ? descriptor.ext.toUpperCase() : '';
  const FileIcon = descriptor?.isSpreadsheet ? FileSpreadsheet
    : descriptor?.officeFamily === 'pptx' ? Presentation
      : descriptor?.isHtml ? FileCode2 : Icon;
  return <span className="cc-personal-item-thumbnail" ref={surface} aria-hidden="true">
    {image ? <img loading="lazy" referrerPolicy="no-referrer" src={image} alt="" onError={() => setImageFailed(true)} />
      : preview ? <img className="cc-personal-file-preview-thumb" src={preview} alt="" />
        : <span className="cc-personal-item-icon">
          <FileIcon size={21} />
          {showFilePreview && format && <span>{format}</span>}
        </span>}
  </span>;
}
