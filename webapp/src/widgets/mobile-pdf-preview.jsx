import React, { memo, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Maximize2, ZoomIn, ZoomOut } from 'lucide-react';
import pdfWorkerURL from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import LoadingState from './loading-state';

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;
const ZOOM_STEP = 0.25;
const MAX_CANVAS_PIXELS = 8_000_000;
const MAX_CANVAS_DIMENSION = 8192;
const MAX_LAYOUT_DIMENSION = 8192;

let pdfJsPromise;

function clampZoom(value) {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
}

function pointerDistance(points) {
  const [first, second] = points;
  return Math.hypot(second.clientX - first.clientX, second.clientY - first.clientY);
}

function pageViewportIsSupported(viewport) {
  return viewport.width <= MAX_LAYOUT_DIMENSION
    && viewport.height <= MAX_LAYOUT_DIMENSION;
}

function canvasOutputScale(viewport) {
  const requestedScale = Math.min(window.devicePixelRatio || 1, 2);
  const pixelBudgetScale = Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, viewport.width * viewport.height));
  const dimensionScale = Math.min(
    MAX_CANVAS_DIMENSION / Math.max(1, viewport.width),
    MAX_CANVAS_DIMENSION / Math.max(1, viewport.height),
  );
  return Math.max(Number.EPSILON, Math.min(requestedScale, pixelBudgetScale, dimensionScale));
}

function clearCanvas(canvas) {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
  canvas.style.width = '0px';
  canvas.style.height = '0px';
  canvas.style.transform = '';
  canvas.style.transformOrigin = '';
}

function clearTextLayer(container) {
  container?.replaceChildren?.();
}

function pageTextFromContent(textContent) {
  if (!Array.isArray(textContent?.items)) return '';
  return textContent.items
    .map((item) => {
      if (!item || typeof item.str !== 'string') return '';
      return `${item.str}${item.hasEOL ? '\n' : ' '}`;
    })
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export async function loadPdfJs() {
  if (!pdfJsPromise) {
    pdfJsPromise = import('pdfjs-dist/legacy/build/pdf.mjs').then((pdfjs) => {
      pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerURL;
      return pdfjs;
    }).catch((error) => {
      pdfJsPromise = null;
      throw error;
    });
  }
  return pdfJsPromise;
}

async function defaultLoadDocument(url, { signal } = {}) {
  const pdfjs = await loadPdfJs();
  if (signal?.aborted) return null;
  return {
    loadingTask: pdfjs.getDocument({ url, withCredentials: true }),
    TextLayer: pdfjs.TextLayer,
  };
}

function pdfPageSize(page, viewportSize, zoom) {
  const width = Math.max(1, (viewportSize.width || 320) - 24);
  const height = viewportSize.height ? Math.max(1, viewportSize.height - 24) : Infinity;
  const scale = Math.min(width / page.width, height / page.height);
  return { width: Math.max(1, Math.floor(page.width * scale * zoom)),
    height: Math.max(1, Math.floor(page.height * scale * zoom)), scale };
}

const PdfPage = React.memo(function PdfPage({ reader, number, visible, viewportSize, zoom, annotationMode }) {
  const canvasRef = useRef(null);
  const textLayerRef = useRef(null);
  const [page, setPage] = useState(null);
  const [metrics, setMetrics] = useState(null);
  const [rendered, setRendered] = useState(null);
  const [error, setError] = useState('');
  const size = pdfPageSize(metrics || DEFAULT_PDF_PAGE, viewportSize, zoom);

  useEffect(() => {
    if (!visible) {
      if (page) {
        page.cleanup?.();
        setPage(null);
      }
      return undefined;
    }
    if (page) return undefined;
    let cancelled = false;
    reader.document.getPage(number).then(next => {
      if (cancelled) {
        next?.cleanup?.();
        return;
      }
      setMetrics(next.getViewport({ scale: 1 }));
      setPage(next);
    }).catch(reason => {
      if (!cancelled) setError(reason?.message || '此页无法打开');
    });
    return () => { cancelled = true; };
  }, [number, page, reader, visible]);

  useEffect(() => () => {
    page?.cleanup?.();
  }, [page]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!visible || !page || !canvas) return undefined;
    let cancelled = false;
    let bitmapTask, textTask;
    const textLayer = textLayerRef.current;
    setRendered(null);
    setError('');
    clearCanvas(canvas);
    clearTextLayer(textLayer);
    const render = async () => {
      if (!pageViewportIsSupported(page.getViewport({ scale: size.scale }))) {
        setError('此 PDF 页面尺寸超出内置阅读器支持范围，请使用系统 PDF 阅读器打开。');
        return;
      }
      const viewport = page.getViewport({ scale: size.scale * zoom });
      const outputScale = canvasOutputScale(viewport);
      canvas.width = Math.max(1, Math.floor(viewport.width * outputScale));
      canvas.height = Math.max(1, Math.floor(viewport.height * outputScale));
      canvas.style.width = size.width + 'px';
      canvas.style.height = size.height + 'px';
      bitmapTask = page.render({
        canvasContext: canvas.getContext('2d', { alpha: false }), viewport,
        transform: outputScale === 1 ? null : [outputScale, 0, 0, outputScale, 0, 0],
      });
      const TextLayer = reader.TextLayer;
      if (TextLayer && typeof page.streamTextContent === 'function') {
        textTask = new TextLayer({ textContentSource: page.streamTextContent({ includeMarkedContent: true }),
          container: textLayer, viewport });
        await Promise.all([bitmapTask.promise, textTask.render()]);
      } else {
        await bitmapTask.promise;
        const content = await page.getTextContent?.({ includeMarkedContent: true });
        if (!cancelled) textLayer.textContent = pageTextFromContent(content);
      }
      if (!cancelled) setRendered({ canvas, scale: size.scale, zoom });
    };
    render().catch(reason => {
      if (!cancelled && reason?.name !== 'RenderingCancelledException') {
        setError('PDF 页面渲染失败：' + (reason?.message || '未知错误'));
      }
    });
    return () => {
      cancelled = true;
      bitmapTask?.cancel?.();
      textTask?.cancel?.();
      clearCanvas(canvas);
      clearTextLayer(textLayer);
    };
  }, [page, reader, size.height, size.scale, size.width, visible, zoom]);

  const ready = visible && rendered && rendered.canvas === canvasRef.current
    && rendered.scale === size.scale && rendered.zoom === zoom;
  return (
    <div className="v3-mobile-pdf-page" style={{ width: size.width, height: size.height }}>
      {visible && (
        <>
          <canvas ref={canvasRef} data-loading-content="" className="v3-mobile-pdf-canvas"
            data-file-annotation-surface="pdf" data-file-annotation-page={number}
            data-file-annotation-ready={ready ? 'true' : 'false'} aria-hidden="true" />
          <div ref={textLayerRef} className="textLayer v3-mobile-pdf-text-layer"
            style={annotationMode ? { pointerEvents: 'none' } : undefined}
            role="document" aria-label={'PDF 第 ' + number + ' 页，共 ' + reader.document.numPages + ' 页'} />
          {error && <div className="v3-mobile-pdf-page-error" role="alert">{error}</div>}
        </>
      )}
    </div>
  );
});

function pdfPageAt(pages, offset) {
  let start = 0;
  let end = pages.length - 1;
  while (start < end) {
    const middle = Math.floor((start + end) / 2);
    const page = pages[middle];
    if (offset < page.offsetTop + page.offsetHeight) end = middle;
    else start = middle + 1;
  }
  return start + 1;
}

const DEFAULT_PDF_PAGE = { width: 612, height: 792 };
const INITIAL_PAGE_RANGE = { first: 1, active: 1, last: 1 };

function MobilePdfPreviewComponent({ url, loadDocument = defaultLoadDocument, annotationMode = false }) {
  const pagesRef = useRef(null);
  const viewportRef = useRef(null);
  const pointersRef = useRef(new Map());
  const panRef = useRef(null);
  const pinchRef = useRef(null);
  const zoomAnchorRef = useRef(null);
  const hintId = useId();
  const [reader, setReader] = useState(null);
  const [range, setRange] = useState(INITIAL_PAGE_RANGE);
  const [zoom, setZoom] = useState(1);
  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0 });
  const [error, setError] = useState('');
  const pageCount = reader?.document.numPages || 0;

  function resetPointerInteraction() {
    pointersRef.current.clear();
    panRef.current = null;
    pinchRef.current = null;
    if (pagesRef.current) pagesRef.current.style.transform = '';
  }

  useEffect(() => {
    let cancelled = false;
    let loadingTask, loadedDocument, disposed;
    const loadController = new AbortController();
    const dispose = () => {
      const resource = loadingTask?.destroy ? loadingTask : loadedDocument;
      if (resource?.destroy) disposed ||= Promise.resolve().then(() => resource.destroy()).catch(() => {});
    };

    setReader(null);
    setRange(INITIAL_PAGE_RANGE);
    setZoom(1);
    setError('');
    zoomAnchorRef.current = null;
    viewportRef.current.scrollTop = 0;
    viewportRef.current.scrollLeft = 0;

    const loadPdf = async () => {
      try {
        const result = await loadDocument(url, { signal: loadController.signal });
        if (!result) return;
        if (result.loadingTask || result.promise) {
          loadingTask = result.loadingTask || result;
          if (cancelled) { dispose(); return; }
          loadedDocument = await loadingTask.promise;
        } else {
          loadedDocument = result;
        }
        if (cancelled) { dispose(); return; }
        setReader({ document: loadedDocument, TextLayer: result.TextLayer });
      } catch (reason) {
        if (!cancelled) setError('PDF 加载失败：' + (reason?.message || '未知错误'));
      }
    };
    void loadPdf();
    return () => {
      cancelled = true;
      loadController.abort();
      dispose();
    };
  }, [loadDocument, url]);

  function updateRange() {
    const viewport = viewportRef.current;
    const pages = pagesRef.current?.children;
    if (!pages?.length || !viewport.clientHeight) return;
    const { scrollTop, clientHeight } = viewport;
    const first = Math.max(1, pdfPageAt(pages, scrollTop) - 1);
    const active = pdfPageAt(pages, scrollTop + clientHeight / 3);
    const last = Math.min(pages.length, pdfPageAt(pages, scrollTop + clientHeight) + 1);
    setRange(previous => previous.first === first && previous.active === active && previous.last === last
      ? previous : { first, active, last });
  }

  useEffect(() => {
    const viewport = viewportRef.current;
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = viewport;
      setViewportSize(previous => width === previous.width && height === previous.height ? previous : { width, height });
      updateRange();
    };
    measure();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    observer?.observe(viewport);
    if (pagesRef.current) observer?.observe(pagesRef.current);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [reader]);

  useLayoutEffect(() => {
    const anchor = zoomAnchorRef.current;
    const viewport = viewportRef.current;
    const page = anchor && pagesRef.current?.children[anchor.page - 1];
    if (page) viewport.scrollTop = page.offsetTop + page.offsetHeight * anchor.fraction - viewport.clientHeight / 3;
    zoomAnchorRef.current = null;
    updateRange();
  }, [reader, viewportSize, zoom]);

  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const gestureZoomRef = useRef(null);

  // Ctrl/Meta + wheel zooms like the image viewer. React attaches wheel
  // handlers passively, so a native non-passive listener is required for
  // preventDefault to stop the browser page zoom. Safari fires non-standard
  // gesture* events for trackpad pinch instead of ctrlKey wheel events.
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return undefined;
    const handleWheel = (event) => {
      if (annotationMode || (!event.ctrlKey && !event.metaKey)) return;
      event.preventDefault();
      changeZoom(zoomRef.current * Math.exp(-Math.max(-100, Math.min(100, event.deltaY)) * 0.008));
    };
    const handleGestureStart = (event) => {
      if (annotationMode) return;
      event.preventDefault();
      gestureZoomRef.current = zoomRef.current;
    };
    const handleGestureChange = (event) => {
      if (annotationMode || !gestureZoomRef.current) return;
      event.preventDefault();
      changeZoom(gestureZoomRef.current * event.scale);
    };
    const handleGestureEnd = () => {
      gestureZoomRef.current = null;
    };
    viewport.addEventListener('wheel', handleWheel, { passive: false });
    viewport.addEventListener('gesturestart', handleGestureStart);
    viewport.addEventListener('gesturechange', handleGestureChange);
    viewport.addEventListener('gestureend', handleGestureEnd);
    return () => {
      viewport.removeEventListener('wheel', handleWheel);
      viewport.removeEventListener('gesturestart', handleGestureStart);
      viewport.removeEventListener('gesturechange', handleGestureChange);
      viewport.removeEventListener('gestureend', handleGestureEnd);
    };
  }, [annotationMode]);

  const changeZoom = (value) => {
    const next = clampZoom(value);
    if (next === zoomRef.current) return;
    const viewport = viewportRef.current;
    const pages = pagesRef.current?.children;
    if (pages?.length) {
      const offset = viewport.scrollTop + viewport.clientHeight / 3;
      const page = pdfPageAt(pages, offset);
      const element = pages[page - 1];
      if (element.offsetHeight) zoomAnchorRef.current = {
        page, fraction: (offset - element.offsetTop) / element.offsetHeight,
      };
    }
    zoomRef.current = next;
    setZoom(next);
  };

  const handlePointerDown = (event) => {
    if (annotationMode || event.defaultPrevented || event.pointerType !== 'touch' || pointersRef.current.size >= 2) return;
    const point = { clientX: event.clientX, clientY: event.clientY };
    pointersRef.current.set(event.pointerId, point);
    event.currentTarget.setPointerCapture?.(event.pointerId);

    if (pointersRef.current.size === 1) {
      panRef.current = {
        pointerId: event.pointerId,
        clientX: event.clientX,
        clientY: event.clientY,
        scrollLeft: event.currentTarget.scrollLeft,
        scrollTop: event.currentTarget.scrollTop,
      };
    } else {
      panRef.current = null;
      const points = Array.from(pointersRef.current.values());
      pinchRef.current = { distance: pointerDistance(points), zoom, targetZoom: zoom };
    }
    if (event.cancelable) event.preventDefault();
  };

  const handlePointerMove = (event) => {
    if (!pointersRef.current.has(event.pointerId)) return;
    pointersRef.current.set(event.pointerId, { clientX: event.clientX, clientY: event.clientY });

    if (pointersRef.current.size === 1 && panRef.current?.pointerId === event.pointerId) {
      event.currentTarget.scrollLeft = panRef.current.scrollLeft - (event.clientX - panRef.current.clientX);
      event.currentTarget.scrollTop = panRef.current.scrollTop - (event.clientY - panRef.current.clientY);
    } else if (pointersRef.current.size === 2 && pinchRef.current) {
      const distance = pointerDistance(Array.from(pointersRef.current.values()));
      const ratio = distance / Math.max(1, pinchRef.current.distance);
      const targetZoom = clampZoom(Math.round(pinchRef.current.zoom * ratio * 20) / 20);
      pinchRef.current.targetZoom = targetZoom;
      if (pagesRef.current) {
        pagesRef.current.style.transformOrigin = 'center top';
        pagesRef.current.style.transform = `scale(${targetZoom / pinchRef.current.zoom})`;
      }
    }
    if (event.cancelable) event.preventDefault();
  };

  const handlePointerEnd = (event) => {
    if (!pointersRef.current.has(event.pointerId)) return;
    pointersRef.current.delete(event.pointerId);
    event.currentTarget.releasePointerCapture?.(event.pointerId);

    if (pinchRef.current && pointersRef.current.size < 2) {
      const targetZoom = pinchRef.current.targetZoom;
      pinchRef.current = null;
      if (pagesRef.current) {
        pagesRef.current.style.transform = '';
        pagesRef.current.style.transformOrigin = '';
      }
      if (targetZoom !== zoom) changeZoom(targetZoom);
    }

    const remainingPointer = Array.from(pointersRef.current.entries())[0];
    if (remainingPointer) {
      const [pointerId, point] = remainingPointer;
      panRef.current = {
        pointerId,
        clientX: point.clientX,
        clientY: point.clientY,
        scrollLeft: event.currentTarget.scrollLeft,
        scrollTop: event.currentTarget.scrollTop,
      };
    } else {
      panRef.current = null;
    }
  };

  const handleLostPointerCapture = (event) => {
    if (!pointersRef.current.has(event.pointerId)) return;
    resetPointerInteraction();
  };

  const controlsDisabled = !reader;

  return (
    <section className="v3-mobile-pdf-preview" aria-label="PDF 阅读器">
      <div className="v3-mobile-pdf-toolbar">
        <output className="v3-mobile-pdf-page-count" aria-label="当前页" aria-live="off">
          {pageCount ? range.active + ' / ' + pageCount : '— / —'}
        </output>
        <div className="v3-mobile-pdf-toolbar-group" aria-label="缩放控件">
          <button
            type="button"
            aria-label="缩小"
            title="缩小"
            disabled={controlsDisabled || zoom <= MIN_ZOOM}
            onClick={() => changeZoom(zoom - ZOOM_STEP)}
          >
            <ZoomOut size={17} />
          </button>
          <output className="v3-mobile-pdf-zoom" aria-live="polite">{Math.round(zoom * 100)}%</output>
          <button
            type="button"
            aria-label="放大"
            title="放大"
            disabled={controlsDisabled || zoom >= MAX_ZOOM}
            onClick={() => changeZoom(zoom + ZOOM_STEP)}
          >
            <ZoomIn size={17} />
          </button>
          <button
            type="button"
            aria-label="适应窗口"
            title="适应窗口"
            disabled={controlsDisabled || zoom === 1}
            onClick={() => changeZoom(1)}
          >
            <Maximize2 size={17} />
          </button>
        </div>
      </div>
      <a
        className="v3-mobile-pdf-accessible-link"
        href={url}
        target="_blank"
        rel="noopener noreferrer"
      >
        使用系统 PDF 阅读器打开可访问版本
      </a>
      <div
        ref={viewportRef}
        data-file-annotation-pdf-active-page={range.active}
        onScroll={updateRange}
        data-loading-region=""
        className="v3-mobile-pdf-viewport"
        role="region"
        aria-label="PDF 页面滚动区域"
        aria-describedby={hintId}
        tabIndex={0}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        onLostPointerCapture={handleLostPointerCapture}
      >
        {!reader && (
          error
            ? <div className="v3-mobile-pdf-status error" role="alert">{error}</div>
            : <div className="v3-mobile-pdf-status"><LoadingState kind="document" label="正在加载 PDF" /></div>
        )}
        <div ref={pagesRef} className="v3-mobile-pdf-pages">
          {reader && Array.from({ length: pageCount }, (_, index) => (
            <PdfPage key={index + 1} reader={reader} number={index + 1}
              visible={index + 1 >= range.first && index + 1 <= range.last}
              viewportSize={viewportSize} zoom={zoom} annotationMode={annotationMode} />
          ))}
        </div>
      </div>
      <p id={hintId} className="v3-mobile-pdf-hint">
        {annotationMode ? '拖动框选当前页的区域' : '上下滚动浏览 PDF'}
      </p>
    </section>
  );
}

const MobilePdfPreview = memo(MobilePdfPreviewComponent);
export default MobilePdfPreview;
