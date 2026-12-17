import { useEffect, useRef, useState } from 'react';
import { getAuthRevision } from '../auth-session';

const thumbnails = new Map();
const thumbnailCacheLimit = 72;

if (typeof window !== 'undefined') window.addEventListener('cc:auth-changed', () => thumbnails.clear());

// Key the consuming component by file version so stale requests cannot replace a newer preview.
export default function useFileThumbnail({ thumbnail, descriptor, showFilePreview, cacheKey }) {
  const [previewFailed, setPreviewFailed] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const [visible, setVisible] = useState(false);
  const [preview, setPreview] = useState(() => showFilePreview && cacheKey ? thumbnails.get(cacheKey) || '' : '');
  const surface = useRef(null);
  const descriptorRef = useRef(descriptor);
  descriptorRef.current = descriptor;
  const image = imageFailed ? '' : (thumbnail || (descriptor?.canPreview && descriptor.isImage ? descriptor.url : ''));
  const needsPreview = Boolean(!image && !preview && !previewFailed && showFilePreview && descriptor?.canPreview && !descriptor.isImage);

  useEffect(() => {
    if (!needsPreview || !surface.current) return;
    if (typeof IntersectionObserver !== 'function') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      setVisible(entry.isIntersecting);
    }, { rootMargin: '32px' });
    observer.observe(surface.current);
    return () => observer.disconnect();
  }, [needsPreview]);

  useEffect(() => {
    if (!needsPreview || !visible) return;
    const controller = new AbortController();
    const { signal } = controller;
    const file = descriptorRef.current;
    const authRevision = getAuthRevision();
    import('../views/personal-home-thumbnail-renderer')
      .then(({ queueFileThumbnail }) => queueFileThumbnail(file, signal))
      .then(bitmap => {
        if (signal.aborted || authRevision !== getAuthRevision()) return;
        if (!bitmap) { setPreviewFailed(true); return; }
        if (cacheKey) {
          thumbnails.delete(cacheKey);
          thumbnails.set(cacheKey, bitmap);
          if (thumbnails.size > thumbnailCacheLimit) thumbnails.delete(thumbnails.keys().next().value);
        }
        setPreview(bitmap);
      })
      .catch(() => { if (!signal.aborted) setPreviewFailed(true); });
    return () => controller.abort();
  }, [cacheKey, needsPreview, visible]);

  return { surface, image, preview, needsPreview, onImageError: () => setImageFailed(true) };
}
