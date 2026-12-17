import { mediaContentBox } from './file-annotations';
import { filePreviewSelectionBox } from './file-preview-dom-screenshots';
import { htmlPreviewTargetCurrent } from './html-preview-bridge';

const VIEWPORT = {
  image: '.image-viewport-scroller',
  pdf: '.v3-mobile-pdf-viewport',
  video: '.file-annotation-video-stage',
  text: '[data-file-annotation-text]',
  cells: '.v3-spreadsheet-grid-wrap',
};

export function pdfAnnotationSurface(root, page) {
  const selected = Number(page ?? root?.querySelector('[data-file-annotation-pdf-active-page]')?.dataset.fileAnnotationPdfActivePage);
  if (Number.isSafeInteger(selected) && selected > 0) {
    return root?.querySelector(`[data-file-annotation-surface="pdf"][data-file-annotation-page="${selected}"]`);
  }
  return root?.querySelector('[data-file-annotation-surface="pdf"]');
}

function cellsRect(surface, target) {
  if (surface.closest('[data-file-annotation-sheet]')?.dataset.fileAnnotationSheet !== target.sheet) return null;
  const cell = (row, column) => surface.querySelector(
    `[data-file-annotation-row="${row}"][data-file-annotation-column="${column}"]`)?.getBoundingClientRect();
  const first = cell(target.row_start, target.column_start);
  const last = cell(target.row_end, target.column_end);
  if (!first || !last) return null;
  return { left: first.left, top: first.top, width: last.right - first.left, height: last.bottom - first.top };
}

function regionRect(surface, kind, target) {
  if (!surface) return null;
  if (kind === 'text') {
    try {
      const { x, y, width, height } = filePreviewSelectionBox(surface, kind, target);
      return { left: x, top: y, width, height };
    } catch { return null; }
  }
  if (kind === 'cells') return cellsRect(surface, target);
  if (kind === 'html' && !htmlPreviewTargetCurrent(surface, target)) return null;
  if (kind === 'pdf' && surface.dataset.fileAnnotationReady !== 'true') return null;
  if (kind === 'video' && (surface.seeking || !surface.paused
    || Math.abs(surface.currentTime - target.time_seconds) > 0.05)) return null;
  const box = mediaContentBox(surface);
  if (!box) return null;
  if (kind === 'html' && (Math.abs(box.width - target.viewport.width) > 1
    || Math.abs(box.height - target.viewport.height) > 1)) return null;
  const { rect } = target;
  return { left: box.x + rect.x * box.width, top: box.y + rect.y * box.height,
    width: rect.width * box.width, height: rect.height * box.height };
}

export function fileRegion(root, kind, target) {
  if (!root) return null;
  const viewport = (VIEWPORT[kind] && root.querySelector(VIEWPORT[kind])) || root;
  const surface = kind === 'pdf' ? pdfAnnotationSurface(root, target.page) : root.querySelector('[data-file-annotation-surface]');
  const rect = regionRect(surface, kind, target);
  if (!rect || !(rect.width > 0 && rect.height > 0)) return null;
  return { rect, viewport };
}

function reveal(viewport, rect) {
  const bounds = viewport.getBoundingClientRect();
  if (rect.left < bounds.left || rect.left + rect.width > bounds.left + bounds.width) {
    viewport.scrollLeft += rect.left - bounds.left + (rect.width - bounds.width) / 2;
  }
  if (rect.top < bounds.top || rect.top + rect.height > bounds.top + bounds.height) {
    viewport.scrollTop += rect.top - bounds.top + (rect.height - bounds.height) / 2;
  }
}

// Reading a location is side-effect free. Only a deliberate card activation
// may change a scroller or seek a player. No outer panel or window is moved.
export function locateFileRegion(root, { kind, target }) {
  const region = fileRegion(root, kind, target);
  if (region) {
    reveal(region.viewport, region.rect);
    return;
  }
  if (kind === 'pdf') {
    // The reader retains a sized page shell while its canvas is virtualized.
    // Scroll to that shell but don't paint anything until that page is ready.
    const viewport = root.querySelector(VIEWPORT.pdf);
    const shell = viewport?.querySelector('.v3-mobile-pdf-pages')?.children[target.page - 1];
    if (shell && !shell.querySelector('.v3-mobile-pdf-page-error')) {
      const box = shell.getBoundingClientRect();
      const { rect } = target;
      reveal(viewport, { left: box.left + rect.x * box.width, top: box.top + rect.y * box.height,
        width: box.width * rect.width, height: box.height * rect.height });
      return;
    }
  }
  if (kind === 'video') {
    const video = root.querySelector('video[data-file-annotation-surface]');
    if (video?.readyState && target.time_seconds <= video.duration) {
      video.pause();
      video.currentTime = target.time_seconds;
      return;
    }
  }
  if (kind === 'html') return '网页视图已变化，无法准确定位。';
  if (kind === 'cells') return `请切换到「${target.sheet}」工作表后再定位。`;
  if (kind === 'text') return '当前预览中找不到这段原文，请切换到文本选区模式再试。';
  return '原选区暂时不可见，请在文件加载完成后重试。';
}
