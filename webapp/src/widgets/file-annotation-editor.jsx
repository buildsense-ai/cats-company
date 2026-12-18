import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Crosshair, Eye, EyeOff, MessageSquareText, Pencil, Send, Trash2, X, Scan } from 'lucide-react';
import { videoTimeLabel } from './video-file-preview';
import { getAuthRevision } from '../auth-session';
import { createAnnotationUploader, retryAnnotationRequest } from '../utils/annotation-send';
import { ownedScreenshotBlock } from '../utils/gateway-annotation-screenshots';
import {
  FILE_ANNOTATIONS_CONTRACT,
  FILE_ANNOTATION_MAX_ANNOTATIONS,
  captureFilePreviewScreenshots,
  fileAnnotationHasScreenshot,
  fileAnnotationScreenshotFiles,
  fileAnnotationSourceMatches,
  fileAnnotationSourceMatchesFile,
  fileAnnotationTargetSummary,
  mediaContentBox,
  normalizeFileAnnotations,
  normalizedRectFromBox,
  textSelectionTarget,
  cellSelectionTarget,
} from '../utils/file-annotations';

import { htmlPreviewTarget } from '../utils/html-preview-bridge';
import positionAnnotationComposer from '../utils/position-annotation-composer';
import { fileRegion, locateFileRegion, pdfAnnotationSurface } from '../utils/file-annotation-regions';
import { annotationArrival } from '../utils/annotation-arrival';
import { createAnnotationHighlight, useAnnotationHighlight } from './annotation-highlight';

const MODE_LABELS = { region: '框选区域', text: '文本选区', cells: '表格选区', whole: '整页/整段' };
const COMMENT_LIMIT = 2000;
const COMMENT_COUNT_THRESHOLD = 1800;
const REGION_KINDS = { image: true, video: true, pdf: true, html: true };
const SURFACE_SELECTOR = '[data-file-annotation-surface]';

const CAPTURE_ERRORS = {
  tainted: '浏览器无法读取当前内容的图片数据。请重新打开文件后重试。',
  unavailable: '当前内容尚未就绪或不可见，请等待加载完成后重试。',
  'bad-geometry': '所选区域无效，请重新选择。',
  'encode-failed': '截图图片生成失败，请重试当前选区。',
  'image-too-large': '截图超过大小限制，请缩小选区后重试。',
};

// B's capturer returns { screenshots, warnings }; the upload helpers consume
// { images, warnings }. Normalize once, here, so the editor owns the shape.
function captureImages(result) {
  const images = result?.images || result?.screenshots || [];
  return { images, warnings: result?.warnings || [], visiblePreview: Boolean(result?.visiblePreview) };
}

function positionRegion(element, rect, viewport) {
  let { left, top, width, height } = rect;
  if (viewport?.width > 0 && viewport.height > 0) {
    const right = Math.min(left + width, viewport.left + viewport.width);
    const bottom = Math.min(top + height, viewport.top + viewport.height);
    left = Math.max(left, viewport.left);
    top = Math.max(top, viewport.top);
    width = right - left;
    height = bottom - top;
  }
  element.hidden = width <= 0 || height <= 0;
  if (element.hidden) return;
  const parent = element.offsetParent || document.documentElement;
  const panel = parent.getBoundingClientRect();
  Object.assign(element.style, {
    left: (left - panel.left - parent.clientLeft + parent.scrollLeft) + 'px',
    top: (top - panel.top - parent.clientTop + parent.scrollTop) + 'px',
    width: width + 'px', height: height + 'px',
  });
}

// File preview annotations. Owns its own mode + draft list; the parent file
// panel stays open. The media surface is the actual img/video/canvas element,
// text comes from a Selection inside the original <pre>, cells from a td.
export default function FileAnnotationEditor({
  file,
  kind,
  contentRef,
  toolbarRef,
  startInRegion = false,
  source,
  onSent,
  onDraftSummaryChange,
  sendInChat = false,
  api,
  onModeChange,
}) {
  const [mode, setMode] = useState(() => startInRegion && REGION_KINDS[kind] ? 'region' : 'off');
  const [toolbar, setToolbar] = useState(null);
  const [drafts, setDrafts] = useState([]);
  const [showSavedRegions, setShowSavedRegions] = useState(true);
  const [link] = useState(createAnnotationHighlight);
  const highlightedId = useAnnotationHighlight(link);
  const [current, setCurrent] = useState(null);
  const currentRef = useRef(null);
  currentRef.current = current;
  const [body, setBody] = useState('');
  const [supplement, setSupplement] = useState('');
  useLayoutEffect(() => {
    if (!drafts.length) setSupplement('');
  }, [drafts.length]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [capturing, setCapturing] = useState(false);
  const [sendProgress, setSendProgress] = useState(null);
  const sending = Boolean(sendProgress);
  const progress = sendProgress || '';
  const [unconfirmed, setUnconfirmed] = useState(null);
  // If an acknowledgement was lost, retry the identical request before
  // sending anything added during that attempt. Never reuse an ID for edits.
  const retryBatch = unconfirmed && unconfirmed.note === supplement.trim()
    && unconfirmed.queue.every((draft, i) => drafts[i] === draft) ? unconfirmed : null;
  const retryPrefix = retryBatch && retryBatch.queue.length < drafts.length;
  const sendLabel = retryPrefix ? `重试上次 ${retryBatch.queue.length} 条批注` : `发送 ${drafts.length} 条批注`;
  const [textOnly, setTextOnly] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [, updateLayout] = useState(0);

  const epochRef = useRef(0);
  const captureControllerRef = useRef(null);
  const layoutReadyRef = useRef(null);
  const bindingRef = useRef(null);
  const sourceRef = useRef(null);
  const sourceRevisionRef = useRef(0);
  const bindingPromiseRef = useRef(null);
  const bindingGenerationRef = useRef(0);
  const sendLockRef = useRef(false);
  const editingDraftIDRef = useRef(null);
  const sentRef = useRef(new Set());
  const composerRef = useRef(null);
  const outlineRef = useRef(null);
  const savedRegionsRef = useRef(null);
  const dragRef = useRef(null);
  const dragOutlineRef = useRef(null);
  const dragFrameRef = useRef(null);
  const inputRef = useRef(null);
  const mountedRef = useRef(true);

  const isRegion = REGION_KINDS[kind] === true && mode === 'region';
  const visualKind = fileAnnotationHasScreenshot(kind);
  const needsScreenshot = visualKind && !textOnly;
  const commentLength = Array.from(body.trim()).length;
  const annotating = mode !== 'off';

  const finishSelectionDrag = useCallback((event) => {
    const drag = dragRef.current;
    if (!drag || (drag.pointerId != null && event?.pointerId != null && drag.pointerId !== event.pointerId)) return null;
    dragRef.current = null;
    if (dragFrameRef.current !== null) cancelAnimationFrame(dragFrameRef.current);
    dragFrameRef.current = null;
    if (dragOutlineRef.current) dragOutlineRef.current.hidden = true;
    setSelecting(false);
    try { drag.surface?.releasePointerCapture?.(drag.pointerId); } catch { /* The browser may have released it already. */ }
    return drag;
  }, []);

  useLayoutEffect(() => {
    setToolbar(toolbarRef?.current || null);
  }, [toolbarRef]);

  useLayoutEffect(() => () => onDraftSummaryChange?.(null), [onDraftSummaryChange]);

  useEffect(() => {
    if (startInRegion && REGION_KINDS[kind]) setMode('region');
  }, [kind, startInRegion]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      captureControllerRef.current?.abort();
      if (dragFrameRef.current !== null) cancelAnimationFrame(dragFrameRef.current);
    };
  }, []);

  const revokeBinding = useCallback(() => {
    const binding = bindingRef.current;
    bindingGenerationRef.current += 1;
    bindingPromiseRef.current = null;
    bindingRef.current = null;
    if (binding?.open_ref) api.revokeFileAnnotationBinding(binding.open_ref).catch(() => {});
  }, [api]);

  // A new source identity invalidates everything captured for the old file.
  useEffect(() => {
    sourceRevisionRef.current += 1;
    epochRef.current += 1;
    captureControllerRef.current?.abort();
    revokeBinding();
    sourceRef.current = null;
    editingDraftIDRef.current = null;
    setBody('');
    setDrafts([]);
    setSupplement('');
    setError('');
    setShowSavedRegions(true);
    setCurrent(null);
    setCapturing(false);
    finishSelectionDrag();
    setTextOnly(false);
    sentRef.current = new Set();
    setUnconfirmed(null);
  }, [source?.topic_id, source?.message_id, source?.attachment_index, file?.name, file?.url, file?.file_key, file?.mime_type, file?.size, finishSelectionDrag, revokeBinding]);

  useEffect(() => () => { revokeBinding(); }, [revokeBinding]);

  useEffect(() => { onModeChange?.(annotating); }, [annotating, onModeChange]);
  useEffect(() => () => onModeChange?.(false), [onModeChange]);

  const invalidateCapture = useCallback((message) => {
    epochRef.current += 1;
    captureControllerRef.current?.abort();
    finishSelectionDrag();
    setCapturing(false);
    if (kind !== 'video') editingDraftIDRef.current = null;
    setCurrent(previous => (kind === 'video' || kind === 'html') && previous
      ? { ...previous, stale: true, capture: null, failure: null, queuedAdd: null } : null);
    if (message) setNotice(message);
  }, [finishSelectionDrag, kind]);

  // Page / seek / zoom / resize all make an in-flight capture stale. Native
  // `seeked` does not bubble, so it is bound on the media element itself.
  useEffect(() => {
    if (mode === 'off') return undefined;
    const root = contentRef?.current;
    const surface = root?.querySelector(SURFACE_SELECTOR);
    let viewportWidth = window.innerWidth;
    let viewportHeight = window.innerHeight;
    const editingComment = () => document.activeElement?.closest?.('.file-annotation-popover');
    const onViewport = (event) => {
      // Navigating back to a saved draft does not invalidate a new selection.
      if (!dragRef.current && !currentRef.current) return;
      if (event?.type === 'scroll' && event.target?.closest?.('.file-annotation-editor, .v3-file-annotation-cards')) return;
      if (kind === 'pdf' || kind === 'html') {
        if (kind === 'pdf' && dragRef.current) finishSelectionDrag();
        if (outlineRef.current || composerRef.current) updateLayout(value => value + 1);
        return;
      }
      if (kind === 'video' || (kind === 'image' && editingDraftIDRef.current)) { updateLayout(value => value + 1); return; }
      if (event?.type === 'resize') {
        const width = window.innerWidth, height = window.innerHeight;
        if (width === viewportWidth && height === viewportHeight) return;
        const keyboardResize = width === viewportWidth && editingComment();
        viewportWidth = width; viewportHeight = height;
        if (keyboardResize) { updateLayout(value => value + 1); return; }
      }
      invalidateCapture('页面或缩放已变化，请重新框选');
    };
    const onSeek = (event) => {
      if (!dragRef.current && !currentRef.current) return;
      if (kind === 'video' && ['seeked', 'loadedmetadata'].includes(event.type)) {
        updateLayout(value => value + 1);
        return;
      }
      invalidateCapture('播放位置已变化，评论已保留。请暂停后重新选择当前帧。');
    };
    const onViewChange = event => {
      if (!dragRef.current && !currentRef.current) return;
      if (kind === 'html') {
        if (editingDraftIDRef.current) { updateLayout(value => value + 1); return; }
        if (dragRef.current || currentRef.current) {
          invalidateCapture(surface?.dataset.fileAnnotationError || '网页内容已变化，已保留批注文字，请重新框选');
        }
        return;
      }
      if (event.detail?.reason === 'resize' || (kind === 'image' && editingDraftIDRef.current)) {
        updateLayout(value => value + 1); return;
      }
      invalidateCapture(surface?.dataset.fileAnnotationError || '页面视图已变化，请重新框选');
    };
    window.addEventListener('resize', onViewport);
    window.addEventListener('scroll', onViewport, true);
    root?.addEventListener('seeked', onSeek, true);
    root?.addEventListener('loadedmetadata', onSeek, true);
    if (kind === 'video') {
      root?.addEventListener('seeking', onSeek, true);
      root?.addEventListener('play', onSeek, true);
    }
    root?.addEventListener('file-annotation-viewchange', onViewChange, true);
    let observer = null;
    if (typeof ResizeObserver === 'function' && root) {
      // Opening the inline composer changes preview bounds, not source content.
      // Page, zoom and DOM changes have their own invalidation events below.
      observer = new ResizeObserver(() => updateLayout(value => value + 1));
      observer.observe(root);
      if (surface) observer.observe(surface);
    }
    let pageObserver = null;
    if (root && typeof MutationObserver === 'function') {
      pageObserver = new MutationObserver(kind === 'pdf' ? (records) => {
        if (dragRef.current && records.some(record => record.target === dragRef.current?.surface)) finishSelectionDrag();
        if (outlineRef.current || composerRef.current) updateLayout(value => value + 1);
      } : onViewport);
      if (kind === 'pdf') {
        pageObserver.observe(root, { subtree: true, attributes: true, attributeFilter: ['width', 'height', 'data-file-annotation-page', 'data-file-annotation-ready'] });
      } else if (kind === 'text' || kind === 'cells') {
        pageObserver.observe(root, { subtree: true, childList: true, characterData: true,
          attributes: true, attributeFilter: ['data-file-annotation-sheet'] });
      }
    }
    return () => {
      window.removeEventListener('resize', onViewport);
      window.removeEventListener('scroll', onViewport, true);
      root?.removeEventListener('seeked', onSeek, true);
      root?.removeEventListener('loadedmetadata', onSeek, true);
      root?.removeEventListener('seeking', onSeek, true);
      root?.removeEventListener('play', onSeek, true);
      root?.removeEventListener('file-annotation-viewchange', onViewChange, true);
      observer?.disconnect();
      pageObserver?.disconnect();
    };
  }, [contentRef, finishSelectionDrag, invalidateCapture, kind, mode]);

  const openBinding = useCallback(async () => {
    const previous = bindingRef.current;
    if (previous && (!previous.expires_at || Date.parse(previous.expires_at) > Date.now())) return previous;
    if (previous) revokeBinding();
    if (bindingPromiseRef.current) return bindingPromiseRef.current;
    const generation = bindingGenerationRef.current;
    const sourceVersion = sourceRef.current?.version;
    const pending = (async () => {
      const binding = await api.openFileAnnotationBinding(source);
      const ref = binding?.open_ref;
      if (!ref) throw new Error('未获得文件批注绑定，请重试');
      if (!mountedRef.current || generation !== bindingGenerationRef.current) {
        api.revokeFileAnnotationBinding(ref).catch(() => {});
        throw new Error('已离开原文件预览');
      }
      if ((sourceVersion && binding.source?.version !== sourceVersion)
        || !fileAnnotationSourceMatchesFile(binding.source, file)
        || (binding.source.file_key && file.file_key && binding.source.file_key !== file.file_key)
        || (binding.source.mime_type && file.mime_type && binding.source.mime_type !== file.mime_type)
        || binding.source.topic_id !== source?.topic_id
        || binding.source.message_id !== source?.message_id
        || binding.source.attachment_index !== source?.attachment_index) {
        api.revokeFileAnnotationBinding(ref).catch(() => {});
        throw new Error('文件来源已变化，请重新打开文件');
      }
      bindingRef.current = binding;
      sourceRef.current = binding.source;
      return binding;
    })();
    bindingPromiseRef.current = pending;
    try { return await pending; }
    finally { if (bindingPromiseRef.current === pending) bindingPromiseRef.current = null; }
  }, [api, file, revokeBinding, source]);

  useLayoutEffect(() => {
    const complete = layoutReadyRef.current;
    layoutReadyRef.current = null;
    complete?.();
  });

  // Copy the selected frame before waiting for the binding request. Evidence
  // is accepted only after the original file's binding has been validated.
  const captureTarget = useCallback(async (target, epoch, signal) => {
    setCapturing(true);
    setError('');
    setNotice('');
    let stage = 'binding';
    try {
      // Text and cell anchors survive reflow. Let the inline composer commit
      // before the asynchronous DOM renderer records the preview dimensions.
      if (kind === 'text' || kind === 'cells') {
        await new Promise((resolve, reject) => {
          const onAbort = () => { layoutReadyRef.current = null; reject(new DOMException('Capture canceled', 'AbortError')); };
          layoutReadyRef.current = () => { signal.removeEventListener('abort', onAbort); resolve(); };
          if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true });
        });
        if (!mountedRef.current || epoch !== epochRef.current) return null;
      }
      const root = contentRef?.current;
      const surface = kind === 'pdf' ? pdfAnnotationSurface(root, target.page) : root?.querySelector(SURFACE_SELECTOR);
      const pending = captureFilePreviewScreenshots(surface, kind, target, { signal })
        .then(result => ({ result }), failure => ({ failure }));
      await openBinding();
      if (!mountedRef.current || epoch !== epochRef.current) return null;
      stage = 'capture';
      const captured = await pending;
      if (captured.failure) throw captured.failure;
      const result = captureImages(captured.result);
      if (!mountedRef.current || epoch !== epochRef.current) return null;
      if (result.images.length !== 2) throw new Error('当前内容无法截图，请重试');
      return { capture: result };
    } catch (failure) {
      if (mountedRef.current && epoch === epochRef.current) {
        const message = stage === 'binding'
          ? `文件来源验证失败：${failure?.message || '请重新打开原文件'}`
          : CAPTURE_ERRORS[failure?.code]
            || (['stale', 'renderer-unavailable', 'capture-timeout'].includes(failure?.code)
              ? failure.message : '截图未能完成，请重试当前选区。');
        return { failure: { stage, message } };
      }
      return null;
    } finally {
      if (mountedRef.current && epoch === epochRef.current) setCapturing(false);
    }
  }, [contentRef, kind, openBinding]);

  const acceptTarget = useCallback(async (target, anchor = null) => {
    if (currentRef.current?.queuedAdd) return false;
    const epoch = ++epochRef.current;
    captureControllerRef.current?.abort();
    const controller = new AbortController();
    captureControllerRef.current = controller;
    if (kind === 'html') setNotice('');
    setCurrent({ target, anchor, capture: null });
    const result = needsScreenshot ? await captureTarget(target, epoch, controller.signal) : null;
    if (!mountedRef.current || epochRef.current !== epoch) return false;
    setCurrent(previous => ({
      target, anchor, capture: result?.capture || null, failure: result?.failure,
      queuedAdd: result?.capture && !result.capture.warnings.length && previous?.target === target
        ? previous.queuedAdd : null,
    }));
    return true;
  }, [captureTarget, kind, needsScreenshot]);

  useLayoutEffect(() => {
    // Desktop users can type immediately. Opening a touch keyboard during
    // capture could change the preview bounds.
    if (current && !current.queuedAdd && !selecting && (!capturing || window.matchMedia?.('(pointer: fine)')?.matches)) {
      inputRef.current?.focus({ preventScroll: true });
    }
  }, [current?.target, capturing, selecting, current?.queuedAdd]);

  const addDraft = useCallback((fromClick = false) => {
    const trimmed = body.trim();
    if (!trimmed || commentLength > COMMENT_LIMIT || !current || current.stale) return;
    const editingID = editingDraftIDRef.current;
    if (!editingID && drafts.length >= FILE_ANNOTATION_MAX_ANNOTATIONS) {
      setNotice(`单次最多添加 ${FILE_ANNOTATION_MAX_ANNOTATIONS} 条批注，请先发送或删除部分批注。`);
      return;
    }
    if (needsScreenshot && !current.capture) {
      if (capturing && !editingID && !current.queuedAdd) {
        const queuedAdd = { epoch: epochRef.current, fromClick };
        setCurrent(previous => previous?.target === current.target && !previous.stale && !previous.failure && !previous.capture?.warnings?.length
          ? { ...previous, queuedAdd } : previous);
      }
      return;
    }
    const draft = {
      id: editingID || `fa_${globalThis.crypto.randomUUID()}`,
      arrival: !editingID && sendInChat && fromClick
        ? annotationArrival(fileRegion(contentRef.current, kind, current.target)?.rect) : null,
      kind,
      body: trimmed,
      target: current.target,
      anchor: current.anchor,
      isRegion: editingID ? drafts.find(item => item.id === editingID)?.isRegion : isRegion,
      capture: textOnly ? null : current.capture || null,
      textOnly: textOnly || !current.capture,
      uploads: [],
    };
    setDrafts(previous => editingID
      ? previous.map(row => row.id === draft.id ? draft : row) : [...previous, draft]);
    if (toolbar && kind === 'image' && isRegion) setMode('off');
    editingDraftIDRef.current = null;
    setTextOnly(false);
    setCurrent(null);
    setBody('');
    setNotice('');
  }, [body, capturing, commentLength, contentRef, current, drafts, isRegion, kind, needsScreenshot, sendInChat, textOnly, toolbar]);

  useEffect(() => {
    if (!current?.queuedAdd || capturing || !current.capture) return;
    if (current.queuedAdd.epoch !== epochRef.current || current.stale || !mountedRef.current) return;
    addDraft(current.queuedAdd.fromClick);
  }, [addDraft, capturing, current]);

  const editDraft = useCallback((draft) => {
    epochRef.current += 1; captureControllerRef.current?.abort();
    setCapturing(false); setNotice(''); setError('');
    setCurrent({ target: draft.target, anchor: draft.anchor, capture: draft.capture || null });
    setBody(draft.body);
    setTextOnly(draft.textOnly);
    editingDraftIDRef.current = draft.id;
    inputRef.current?.focus({ preventScroll: true });
  }, []);

  const removeDraft = useCallback((id) => {
    if (sendLockRef.current) return;
    setUnconfirmed(batch => batch?.queue.some(draft => draft.id === id) ? null : batch);
    if (editingDraftIDRef.current === id) {
      epochRef.current += 1;
      captureControllerRef.current?.abort();
      editingDraftIDRef.current = null;
      setCurrent(null); setBody('');
      setCapturing(false); setTextOnly(false); setNotice('');
    }
    setDrafts((previous) => previous.filter((item) => item.id !== id));
  }, []);

  const clearDrafts = useCallback(() => {
    epochRef.current += 1; captureControllerRef.current?.abort();
    editingDraftIDRef.current = null;
    setCapturing(false); setBody('');
    setDrafts([]);
    setUnconfirmed(null);
    setSupplement('');
    setError('');
    setCurrent(null);
    setNotice('');
  }, []);

  const changeMode = useCallback((next) => {
    if (next === mode) return;
    finishSelectionDrag();
    if (next !== 'off' && current) {
      epochRef.current += 1; captureControllerRef.current?.abort();
      setCurrent(null); setCapturing(false);
      if (editingDraftIDRef.current) {
        editingDraftIDRef.current = null;
        setBody('');
        setTextOnly(false);
      }
    }
    if (next !== 'off' && kind === 'video') contentRef?.current?.querySelector('video')?.pause();
    if (next === 'off') {
      editingDraftIDRef.current = null;
      setBody('');
      epochRef.current += 1;
      captureControllerRef.current?.abort();
      setCurrent(null);
      setCapturing(false);
      setTextOnly(false);
    }
    setMode(next);
    setError('');
    setNotice('');
  }, [contentRef, current, finishSelectionDrag, kind, mode]);

  // Escape cancels the pending selection only; the file panel keeps its own
  // Escape handling for actually closing.
  useEffect(() => {
    if (mode === 'off' && !current) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (document.activeElement?.closest('[role="alertdialog"], .file-annotation-snapshot')) return;
      event.preventDefault();
      event.stopPropagation();
      editingDraftIDRef.current = null;
      setBody('');
      epochRef.current += 1;
      captureControllerRef.current?.abort();
      finishSelectionDrag();
      setCurrent(null);
      setCapturing(false);
      setTextOnly(false);
      setNotice('');
      if (!current) setMode('off');
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [current, finishSelectionDrag, mode]);

  // Upload evidence first. One snapshot, one message and one acknowledgement
  // keep the agent from starting work on a partially uploaded batch.
  const send = useCallback(async () => {
    if (sendLockRef.current || drafts.length === 0) return;
    sendLockRef.current = true;
    setError('');
    const queue = retryBatch?.queue || drafts.filter(draft => !sentRef.current.has(draft.id));
    const note = supplement.trim();
    const sourceRevision = sourceRevisionRef.current;
    const authRevision = getAuthRevision();
    const isCurrentSource = () => mountedRef.current && sourceRevisionRef.current === sourceRevision;
    const assertCurrent = () => {
      if (!isCurrentSource()) throw new Error('已离开原文件预览');
      if (authRevision !== getAuthRevision()) throw new Error('登录状态已变化，请重新打开文件。');
    };
    const upload = createAnnotationUploader(file => api.uploadImage(file));
    const submit = request => retryAnnotationRequest(() => api.sendFileAnnotations(request), assertCurrent);
    let acknowledged = false;
    let attempt;
    let attemptedBinding;
    try {
      if (!queue.length) return;
      if (Array.from(note).length > COMMENT_LIMIT) {
        throw new Error('补充说明不能超过 2000 字，请缩短后发送。');
      }
      setSendProgress('正在准备批注…');
      const binding = await openBinding();
      assertCurrent();
      const fileAnnotations = normalizeFileAnnotations({
        contract_version: FILE_ANNOTATIONS_CONTRACT,
        source: binding.source,
        annotations: queue.map(({ id, kind, body, target }) => ({ id, kind, body, target })),
        ...(note ? { supplement: note } : {}),
      });
      if (!fileAnnotations) throw new Error('这批批注内容过长或定位无效。批注和定位信息合计不能超过 16 KiB，请缩短评论或检查选区。');
      const images = [];
      for (const [index, draft] of queue.entries()) {
        assertCurrent();
        if (visualKind && !draft.textOnly) {
          if (draft.capture?.images?.length !== 2) throw new Error(`批注 ${index + 1} 缺少截图，请重新添加。`);
          setSendProgress(`正在准备批注 ${index + 1}/${queue.length}…`);
          // Owned uploads are cached per draft: a retry after a lost response
          // must not upload different bytes under the same client id.
          if (draft.uploads.length < draft.capture.images.length) {
            const files = fileAnnotationScreenshotFiles(draft.capture);
            for (let i = draft.uploads.length; i < files.length; i++) {
              const receipt = await upload(files[i], assertCurrent);
              assertCurrent();
              draft.uploads.push(ownedScreenshotBlock(receipt, draft.capture.images[i]));
            }
          }
          for (const block of draft.uploads) {
            images.push({ ...block, payload: { ...block.payload, annotation_id: draft.id } });
          }
        }
      }
      assertCurrent();
      setSendProgress(`正在发送 ${queue.length} 条批注…`);
      attempt = retryBatch || { queue, note, clientID: `fa_${globalThis.crypto.randomUUID()}` };
      const request = {
        open_ref: binding.open_ref,
        client_msg_id: attempt.clientID,
        file_annotations: fileAnnotations,
        ...(images.length ? { content_blocks: images } : {}),
      };
      let result;
      try {
        attemptedBinding = binding;
        result = await submit(request);
      } catch (failure) {
        assertCurrent();
        if ((failure?.data?.code || failure?.data?.error) !== 'file_open_binding_invalid') throw failure;
        if (bindingRef.current === binding) revokeBinding();
        attemptedBinding = await openBinding();
        result = await submit({ ...request, open_ref: attemptedBinding.open_ref });
      }
      assertCurrent();
      acknowledged = true;
      for (const draft of queue) sentRef.current.add(draft.id);
      setUnconfirmed(null);
      setDrafts(previous => previous.filter(item => !queue.includes(item)));
      setSupplement('');
      onSent?.(result, sourceRef.current?.topic_id, true);
    } catch (failure) {
      if (isCurrentSource()) {
        if (attempt && !acknowledged && (!failure?.status || failure.status >= 500)) setUnconfirmed(attempt);
        const code = failure?.data?.code || failure?.data?.error;
        if (code === 'file_open_binding_invalid') {
          if (bindingRef.current === attemptedBinding) revokeBinding();
          setError('文件连接已失效，未发送的批注已保留。再次发送会重新验证文件。');
        } else if (code === 'artifact_screenshots_invalid') {
          setError('截图校验失败，整批批注已保留。请检查截图后重试。');
        } else if (code === 'file_annotations_invalid') {
          setError('批注内容过长或定位无效，整批批注已保留。请缩短评论或检查选区。');
        } else {
          setError(failure?.message || '批注发送失败，草稿已保留。');
        }
      }
    } finally {
      sendLockRef.current = false;
      if (mountedRef.current) setSendProgress(null);
      if (acknowledged && authRevision === getAuthRevision()) window.dispatchEvent(new Event('cc:data-changed'));
    }
  }, [api, drafts, onSent, openBinding, retryBatch, revokeBinding, supplement, visualKind]);

  // --- selection handlers -------------------------------------------------

  const cellFromPoint = useCallback((event) => {
    const cell = event.target?.closest?.('[data-file-annotation-row]');
    if (!cell) return null;
    // The sheet root carries the sheet name; body/wrapper does not.
    const root = contentRef?.current?.querySelector('[data-file-annotation-sheet]')
      || cell.closest('[data-file-annotation-sheet]');
    return root ? { cell, root } : null;
  }, [contentRef]);

  const onPointerDown = useCallback((event) => {
    if (dragRef.current || (event.button != null && event.button !== 0)) return;
    if (editingDraftIDRef.current || currentRef.current?.queuedAdd) return;
    if (mode === 'cells') {
      const hit = cellFromPoint(event);
      if (hit) {
        event.preventDefault();
        dragRef.current = { cellStart: hit.cell, root: hit.root, pointerId: event.pointerId };
        setSelecting(true);
      }
      return;
    }
    if (!isRegion) return;
    const root = contentRef?.current;
    const surface = kind === 'pdf' ? event.target?.closest?.('[data-file-annotation-surface="pdf"]') : root?.querySelector(SURFACE_SELECTOR);
    if (kind === 'pdf' && !root?.contains(surface)) return;
    if (!surface || (event.target !== surface && !surface.contains(event.target))) return;
    if (kind === 'video') surface.pause?.();
    const box = mediaContentBox(surface);
    if (!box) return;
    if (kind === 'html' && surface.dataset.fileAnnotationReady !== 'true') {
      setNotice(surface.dataset.fileAnnotationError || 'HTML 页面尚未就绪，请稍候再框选');
      return;
    }
    if (kind === 'pdf' && surface.dataset.fileAnnotationReady === 'false') {
      setNotice('当前页尚未渲染完成，请稍候再框选');
      return;
    }
    event.preventDefault();
    dragRef.current = { startX: event.clientX, startY: event.clientY, box, moved: false,
      pointerId: event.pointerId, surface, timeSeconds: kind === 'video' ? Number(surface.currentTime) : undefined };
    setSelecting(true);
    try { surface.setPointerCapture?.(event.pointerId); } catch { /* synthetic or released pointer */ }
  }, [cellFromPoint, contentRef, isRegion, kind, mode]);

  const onPointerMove = useCallback((event) => {
    const drag = dragRef.current;
    if (!drag?.surface || (drag.pointerId != null && event.pointerId != null && drag.pointerId !== event.pointerId)) return;
    const moved = drag.moved || Math.abs(event.clientX - drag.startX) > 4 || Math.abs(event.clientY - drag.startY) > 4;
    drag.moved = moved;
    drag.lastX = event.clientX;
    drag.lastY = event.clientY;
    if (!moved || dragFrameRef.current !== null) return;
    dragFrameRef.current = requestAnimationFrame(() => {
      dragFrameRef.current = null;
      const outline = dragOutlineRef.current;
      if (!outline || dragRef.current !== drag) return;
      positionRegion(outline, {
        left: Math.min(drag.startX, drag.lastX),
        top: Math.min(drag.startY, drag.lastY),
        width: Math.abs(drag.lastX - drag.startX),
        height: Math.abs(drag.lastY - drag.startY),
      }, contentRef?.current?.getBoundingClientRect());
    });
  }, [contentRef]);

  const onPointerUp = useCallback(async (event) => {
    const drag = finishSelectionDrag(event);
    if (!drag) return;
    // Cells: a real press-drag release across td cells selects the range.
    if (drag.cellStart) {
      const hit = cellFromPoint(event);
      const last = hit?.cell || drag.cellStart;
      let target;
      try {
        target = cellSelectionTarget(drag.cellStart, last, drag.root);
      } catch {
        target = null;
      }
      if (target) {
        const first = drag.cellStart.getBoundingClientRect();
        const end = last.getBoundingClientRect();
        await acceptTarget(target, { left: Math.min(first.left, end.left), right: Math.max(first.right, end.right), top: Math.min(first.top, end.top), bottom: Math.max(first.bottom, end.bottom) });
      }
      return;
    }
    const endX = Number.isFinite(event.clientX) ? event.clientX : drag.lastX ?? drag.startX;
    const endY = Number.isFinite(event.clientY) ? event.clientY : drag.lastY ?? drag.startY;
    const rect = {
      x: Math.min(drag.startX, endX),
      y: Math.min(drag.startY, endY),
      width: Math.abs(endX - drag.startX),
      height: Math.abs(endY - drag.startY),
    };
    if (rect.width < 4 || rect.height < 4) return;
    let normalized;
    try {
      normalized = normalizedRectFromBox(rect, drag.box);
    } catch {
      setNotice('选区无效，请重新框选');
      return;
    }
    if (!normalized || normalized.width < 0.005 || normalized.height < 0.005) return;
    let target = { rect: normalized };
    if (kind === 'html') {
      try { target = htmlPreviewTarget(contentRef?.current?.querySelector(SURFACE_SELECTOR), normalized); }
      catch (error) { setNotice(error.message); return; }
    }
    if (kind === 'pdf') {
      const page = Number(drag.surface.dataset.fileAnnotationPage || 0);
      if (!page) { setNotice('当前页信息缺失，请稍候再框选'); return; }
      target.page = page;
    }
    if (kind === 'video') {
      const video = contentRef?.current?.querySelector(`${SURFACE_SELECTOR}`);
      if (video && Number.isFinite(video.currentTime)) {
        if (Math.abs(Number(video.currentTime) - drag.timeSeconds) > 0.05) {
          setNotice('视频画面已变化，请暂停后重新框选'); return;
        }
        target.time_seconds = drag.timeSeconds;
        video.pause?.();
      }
    }
    await acceptTarget(target);
  }, [acceptTarget, cellFromPoint, contentRef, finishSelectionDrag, kind]);

  useEffect(() => {
    if (!isRegion && mode !== 'cells') return undefined;
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', finishSelectionDrag);
    window.addEventListener('lostpointercapture', finishSelectionDrag);
    window.addEventListener('blur', finishSelectionDrag);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', finishSelectionDrag);
      window.removeEventListener('lostpointercapture', finishSelectionDrag);
      window.removeEventListener('blur', finishSelectionDrag);
    };
  }, [finishSelectionDrag, isRegion, mode, onPointerMove, onPointerUp]);

  const selectText = useCallback(() => {
    if (mode !== 'text') return;
    const pre = contentRef?.current?.querySelector('[data-file-annotation-text]');
    if (!pre) return;
    let target;
    try {
      const selection = window.getSelection();
      target = textSelectionTarget(pre, selection);
      if (target) {
        const box = selection.getRangeAt(0).getBoundingClientRect?.();
        void acceptTarget(target, box ? { left: box.left, right: box.right, top: box.top, bottom: box.bottom } : null);
      }
    } catch {
      target = null;
    }
  }, [acceptTarget, contentRef, mode]);

  const selectCells = useCallback((event) => {
    const hit = cellFromPoint(event);
    if (!hit) return;
    let target;
    try {
      target = cellSelectionTarget(hit.cell, hit.cell, hit.root);
    } catch {
      target = null;
    }
    if (target) void acceptTarget(target);
  }, [acceptTarget, cellFromPoint]);

  const selectWhole = useCallback(() => {
    if (kind === 'pdf') {
      const canvas = pdfAnnotationSurface(contentRef?.current);
      const page = Number(canvas?.dataset.fileAnnotationPage || 0);
      if (!page || canvas?.dataset.fileAnnotationReady === 'false') {
        setNotice('当前页尚未渲染完成，请稍候');
        return;
      }
      return acceptTarget({ rect: { x: 0, y: 0, width: 1, height: 1 }, page });
    } else if (kind === 'video') {
      const video = contentRef?.current?.querySelector(SURFACE_SELECTOR);
      if (!video) return;
      video.pause?.();
      return acceptTarget({ rect: { x: 0, y: 0, width: 1, height: 1 }, time_seconds: Number(video.currentTime || 0) });
    } else if (kind === 'html') {
      try { return acceptTarget(htmlPreviewTarget(contentRef?.current?.querySelector(SURFACE_SELECTOR), { x: 0, y: 0, width: 1, height: 1 })); }
      catch (error) { setNotice(error.message); return false; }
    } else if (kind === 'image') {
      return acceptTarget({ rect: { x: 0, y: 0, width: 1, height: 1 } });
    }
  }, [acceptTarget, cellFromPoint, contentRef, kind]);

  useLayoutEffect(() => {
    if (mode === 'off') return undefined;
    const root = contentRef?.current;
    if (!root) return undefined;
    const selectCellWithKey = (event) => {
      if (mode === 'cells' && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault();
        selectCells(event);
      }
    };
    const framePointer = (event) => {
      const frame = root.querySelector(SURFACE_SELECTOR);
      if (kind !== 'html' || event.target !== frame) return;
      const data = event.detail, box = frame.getBoundingClientRect();
      const pointer = { target: frame, clientX: box.left + data.x, clientY: box.top + data.y, preventDefault() {} };
      if (data.event === 'pointerdown') onPointerDown(pointer);
      else if (data.event === 'pointermove') onPointerMove(pointer);
      else if (data.event === 'pointerup') void onPointerUp(pointer);
      else finishSelectionDrag(pointer);
    };
    root.dataset.fileAnnotationMode = mode;
    root.addEventListener('file-annotation-pointer', framePointer);
    root.addEventListener('pointerdown', onPointerDown);
    if (mode === 'text') root.addEventListener('mouseup', selectText);
    root.addEventListener('keydown', selectCellWithKey);
    const frameEscape = event => {
      if (kind === 'html' && event.key === 'Escape') invalidateCapture();
    };
    root.addEventListener('keydown', frameEscape);
    return () => {
      root.removeEventListener('keydown', frameEscape);
      delete root.dataset.fileAnnotationMode;
      root.removeEventListener('file-annotation-pointer', framePointer);
      root.removeEventListener('pointerdown', onPointerDown);
      root.removeEventListener('mouseup', selectText);
      root.removeEventListener('keydown', selectCellWithKey);
    };
  }, [contentRef, finishSelectionDrag, invalidateCapture, kind, mode, onPointerDown, onPointerMove, onPointerUp, selectCells, selectText]);

  useEffect(() => {
    if (mode !== 'whole') return undefined;
    if (kind !== 'pdf' && kind !== 'html') { void selectWhole(); return undefined; }
    const root = contentRef?.current;
    let active = true, timer;
    setNotice(kind === 'html' ? '正在加载 HTML 页面…' : '正在加载当前 PDF 页面…');
    const tryReadyPage = () => {
      clearTimeout(timer);
      const surface = kind === 'pdf' ? pdfAnnotationSurface(root) : root?.querySelector(SURFACE_SELECTOR);
      if (surface?.dataset.fileAnnotationReady !== 'true') return;
      // Initial fit-width measurement can immediately restart a first render.
      // Wait for layout to settle, and keep watching if that capture goes stale.
      timer = setTimeout(async () => {
        if (!active) return;
        const accepted = await selectWhole();
        if (accepted && active) { observer.disconnect(); setNotice(''); }
      }, 80);
    };
    const observer = new MutationObserver(tryReadyPage);
    if (root) observer.observe(root, { subtree: true, childList: true, attributes: true,
      attributeFilter: ['width', 'height', 'data-file-annotation-ready', 'data-file-annotation-pdf-active-page'] });
    tryReadyPage();
    return () => { active = false; clearTimeout(timer); observer.disconnect(); };
  }, [contentRef, kind, mode, selectWhole]);

  const availableModes = kind === 'text' ? ['text'] : kind === 'cells' ? ['cells'] : ['region', 'whole'];
  const regionDrafts = useMemo(() => sendInChat ? drafts : toolbar && kind === 'image'
    ? drafts.filter(draft => draft.isRegion && draft.target.rect) : [], [drafts, kind, sendInChat, toolbar]);
  const visibleRegions = showSavedRegions ? regionDrafts : regionDrafts.filter(draft => draft.id === highlightedId);
  const listedDrafts = regionDrafts.length ? drafts.filter(draft => !regionDrafts.includes(draft)) : drafts;
  const compactSend = kind === 'image' && regionDrafts.length > 0 && listedDrafts.length === 0;
  const editingDraft = drafts.find(draft => draft.id === editingDraftIDRef.current);
  const hasUnsavedComment = Boolean(current && body.trim() !== (editingDraft?.body || ''));
  const editingId = current ? editingDraft?.id : undefined;

  const locateDraft = useCallback(id => {
    const draft = drafts.find(item => item.id === id);
    if (!draft || !mountedRef.current || !contentRef.current?.isConnected) return '已离开原文件预览。';
    const reason = locateFileRegion(contentRef.current, draft);
    if (!reason) setShowSavedRegions(true);
    return reason;
  }, [contentRef, drafts]);

  const openDraftForEditing = useCallback((id) => {
    if (sendLockRef.current) return;
    if (editingId === id) {
      inputRef.current?.focus({ preventScroll: true });
      return;
    }
    if (hasUnsavedComment) return;
    const draft = drafts.find(item => item.id === id);
    if (!draft) return;
    finishSelectionDrag();
    if (draft.kind === 'image' && draft.isRegion) {
      setMode('off');
      setShowSavedRegions(true);
    }
    editDraft(draft);
  }, [drafts, editDraft, editingId, finishSelectionDrag, hasUnsavedComment]);

  useLayoutEffect(() => {
    if (!onDraftSummaryChange) return;
    onDraftSummaryChange(drafts.length || hasUnsavedComment ? {
      source,
      entries: drafts.map(({ id, body, capture, arrival }, index) => ({
        id, body, arrival, number: index + 1,
        thumbnail: capture?.images?.find(image => image.role === 'crop')?.data_url || '',
      })),
      link,
      onLocate: locateDraft,
      editingId,
      hasUnsavedComment,
      sending,
      progress,
      sendLabel,
      retryPrefix,
      canSend: !current && !selecting && !sending,
      error,
      supplement,
      setSupplement,
      onSend: send,
      onEdit: openDraftForEditing,
      onRemove: removeDraft,
    } : null);
  }, [current, drafts, editingId, error, hasUnsavedComment, link, locateDraft, onDraftSummaryChange, openDraftForEditing, progress, removeDraft, retryPrefix, selecting, send, sendLabel, sending, source, supplement]);

  const showOutline = Boolean(!selecting && current?.target?.rect && !current.stale);
  useLayoutEffect(() => {
    const outline = outlineRef.current;
    if (!outline) return undefined;
    const root = contentRef?.current;
    const viewport = (kind === 'pdf' && root?.querySelector('.v3-mobile-pdf-viewport')) || root;
    const position = () => {
      const region = fileRegion(root, kind, current.target);
      if (!region) { outline.hidden = true; return; }
      positionRegion(outline, region.rect, region.viewport.getBoundingClientRect());
    };
    position();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(position) : null;
    if (viewport) observer?.observe(viewport);
    if (kind === 'pdf') viewport?.addEventListener('scroll', position);
    return () => {
      observer?.disconnect();
      if (kind === 'pdf') viewport?.removeEventListener('scroll', position);
    };
  });

  useLayoutEffect(() => {
    const group = savedRegionsRef.current;
    const root = contentRef?.current;
    if (!group || !root) return undefined;
    const buttons = [...group.children];
    const position = () => {
      visibleRegions.forEach(({ target }, index) => {
        const button = buttons[index];
        const region = fileRegion(root, kind, target);
        if (region) positionRegion(button, region.rect, region.viewport.getBoundingClientRect());
        else button.hidden = true;
        if (button.hidden) link.clear(button);
      });
    };
    // The markers let pointer events through so users can pan, select text or
    // draw overlapping regions. Also hit-test the visible area behind each badge.
    const track = event => {
      if (!showSavedRegions || dragRef.current || event.buttons) return;
      let { clientX: x, clientY: y } = event;
      if (event.type === 'file-annotation-pointer') {
        if (event.detail.event !== 'pointermove') return;
        const frame = event.target.getBoundingClientRect();
        x = frame.left + event.detail.x;
        y = frame.top + event.detail.y;
      }
      const index = buttons.findLastIndex(button => {
        if (button.hidden) return false;
        const bounds = button.getBoundingClientRect();
        return x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom;
      });
      link.hover(group, visibleRegions[index]?.id);
    };
    const leave = () => link.clear(group);
    position();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(position) : null;
    observer?.observe(root);
    root.querySelectorAll(SURFACE_SELECTOR).forEach(surface => observer?.observe(surface));
    const mutations = new MutationObserver(position);
    mutations.observe(root, { childList: true, subtree: true, characterData: true, attributes: true,
      attributeFilter: ['width', 'height', 'style', 'data-file-annotation-sheet', 'data-file-annotation-ready', 'data-file-annotation-page'] });
    const events = ['scroll', 'file-annotation-viewchange', 'seeking', 'seeked', 'pause', 'play'];
    events.forEach(type => root.addEventListener(type, position, true));
    root.addEventListener('pointermove', track);
    root.addEventListener('file-annotation-pointer', track);
    root.addEventListener('pointerleave', leave);
    window.addEventListener('resize', position);
    return () => {
      observer?.disconnect();
      mutations.disconnect();
      events.forEach(type => root.removeEventListener(type, position, true));
      root.removeEventListener('pointermove', track);
      root.removeEventListener('file-annotation-pointer', track);
      root.removeEventListener('pointerleave', leave);
      leave();
      buttons.forEach(button => link.clear(button));
      window.removeEventListener('resize', position);
    };
  }, [contentRef, kind, link, showSavedRegions, visibleRegions]);

  useLayoutEffect(() => {
    const composer = toolbar && composerRef.current;
    const root = contentRef?.current;
    if (!composer || !root) return undefined;
    const position = () => {
      const outline = outlineRef.current;
      const viewport = root.getBoundingClientRect();
      const anchor = (outline && !outline.hidden ? outline.getBoundingClientRect() : null) || current.anchor;
      positionAnnotationComposer(composer, viewport, current.stale ? null : anchor);
    };
    position();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(position) : null;
    observer?.observe(root);
    observer?.observe(composer);
    if (kind === 'pdf') root.addEventListener('scroll', position, true);
    window.visualViewport?.addEventListener('resize', position);
    window.visualViewport?.addEventListener('scroll', position);
    return () => {
      observer?.disconnect();
      if (kind === 'pdf') root.removeEventListener('scroll', position, true);
      window.visualViewport?.removeEventListener('resize', position);
      window.visualViewport?.removeEventListener('scroll', position);
    };
  });

  const cancelSelection = () => {
    epochRef.current += 1;
    captureControllerRef.current?.abort();
    editingDraftIDRef.current = null;
    finishSelectionDrag();
    setCapturing(false); setCurrent(null); setBody(''); setNotice(''); setTextOnly(false);
  };
  const targetLabel = target => kind === 'video'
    ? videoTimeLabel(target.time_seconds) : fileAnnotationTargetSummary(kind, target);

  const controls = (
      <div className="file-annotation-toolbar" role="group" aria-label="文件批注">
        {!toolbar && <span className="file-annotation-toolbar-title"><MessageSquareText size={16} /><strong>批注</strong>
          {drafts.length > 0 && <span className="file-annotation-count">{drafts.length}</span>}
        </span>}
        <div className="file-annotation-modes">
          {availableModes.filter(item => !(toolbar && kind === 'image' && item === 'whole')).map(item => {
            const documentAnnotation = toolbar && item === 'region' && (kind === 'pdf' || kind === 'html');
            const label = item === 'whole' && kind === 'video' ? '批注当前帧'
              : item === 'whole' && kind === 'html' ? '当前可见页'
                : item === 'whole' && kind === 'pdf' ? '批注当前页'
                : documentAnnotation ? '批注' : MODE_LABELS[item];
            const Icon = documentAnnotation ? Pencil : item === 'region' ? Crosshair : Scan;
            return (
              <button key={item} type="button"
                className={`file-annotation-mode${mode === item ? ' is-active' : ''}`}
                data-selection={item} aria-label={label} title={documentAnnotation ? '框选区域批注' : label} aria-pressed={mode === item}
                onClick={() => {
                  if (item === 'whole' && mode === 'whole') {
                    if (!current || current.stale) void selectWhole();
                    else setNotice('请先完成或取消当前选区');
                  } else changeMode(mode === item ? 'off' : item);
                }}>
                <Icon size={16} aria-hidden="true" />
                <span>{label}</span>
              </button>
            );
          })}
          {regionDrafts.length > 0 && <button type="button" className={`file-annotation-mode${showSavedRegions ? ' is-active' : ''}`}
            data-selection="saved-regions" aria-pressed={showSavedRegions}
            aria-label={showSavedRegions ? '隐藏选区' : '显示选区'} title={showSavedRegions ? '隐藏选区' : '显示选区'}
            onClick={() => setShowSavedRegions(visible => !visible)}>
            {showSavedRegions ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
            <span>{showSavedRegions ? '隐藏选区' : '显示选区'}</span>
          </button>}
        </div>
        {mode !== 'off' && (!toolbar || (kind === 'image' && mode === 'whole')) && <button className="file-annotation-icon-button" type="button" aria-label="退出批注"
          title="退出批注" onClick={() => changeMode('off')}><X size={16} /></button>}
        {!current && mode !== 'off' && !(error && (sendInChat || compactSend)) && (!toolbar || error || notice) && <p className={`file-annotation-hint${error ? ' is-error' : ''}`} role={error ? 'alert' : 'status'}>
          {error || notice || (kind === 'video' ? '调整播放进度，暂停后框选区域或批注当前帧。'
            : kind === 'text' ? '选中原文中的文字，即可添加批注。'
              : kind === 'cells' ? '点击或拖选单元格，即可添加批注。' : '在画面上拖动选择区域。Esc 取消选区。')}
        </p>}
        {toolbar && kind === 'image' && mode === 'off' && <button type="button" className="file-annotation-keyboard-target"
          onClick={() => changeMode('whole')}>批注整张图片</button>}
      </div>
  );

  return (
    <div className="file-annotation-editor" data-kind={kind} data-mode={mode} data-inline={toolbar ? true : undefined}
      data-compact-send={compactSend || undefined} data-selecting={selecting || undefined}>
      {toolbar ? createPortal(controls, toolbar) : controls}
      {!toolbar && !current && kind === 'html' && mode !== 'off' && <div className="file-annotation-empty">
        <Crosshair size={24} aria-hidden="true" /><strong>在页面中选择区域</strong>
        <p>可拖动框选，也可批注整个当前可见页面。</p>
      </div>}
      {current && !selecting && <section ref={composerRef} className="file-annotation-current file-annotation-popover"
        data-anchored={toolbar ? true : undefined} role="dialog" aria-label="批注内容">
        {kind !== 'image' && <div className="file-annotation-composer-heading">
          <strong className="file-annotation-popover-target">{kind === 'video' ? '视频帧 · ' : ''}{targetLabel(current.target)}</strong>
        </div>}
        <textarea ref={inputRef} aria-label="批注内容" placeholder="描述这里需要怎样修改…"
          value={body} onChange={event => {
            if (current.queuedAdd) setCurrent(previous => previous && { ...previous, queuedAdd: null });
            setBody(event.currentTarget.value);
          }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); addDraft(); }
          }} />
        {current.stale && <p className="file-annotation-popover-error" role="alert">{notice || (kind === 'html'
          ? '网页内容已变化，已保留批注文字，请重新框选' : '画面已变化，评论已保留。请重新选择当前帧。')}</p>}
        {current.failure && !textOnly && <div role="alert" className="file-annotation-popover-error">
          <p>{current.failure.message}</p>
          <div className="file-annotation-recovery">
            <button type="button" className="file-annotation-retry" disabled={capturing}
              onClick={() => void acceptTarget(current.target, current.anchor)}>重试当前选区</button>
            {current.failure.stage === 'capture' && <button type="button" className="file-annotation-retry" onClick={() => {
              setTextOnly(true);
              inputRef.current?.focus({ preventScroll: true });
            }}>仅发送文字与定位</button>}
          </div>
        </div>}
        {current.capture?.warnings?.length > 0 && <p role="status" className="file-annotation-countdown">
          {current.capture.warnings.join('；')}
        </p>}
        {commentLength >= COMMENT_COUNT_THRESHOLD &&
          <p className={`file-annotation-countdown${commentLength > COMMENT_LIMIT ? ' is-error' : ''}`}>
            {commentLength} / {COMMENT_LIMIT}
          </p>}
        <div className="file-annotation-composer-tools">
          {needsScreenshot && capturing && <span className="file-annotation-capture-pending" role="status">
            {current.queuedAdd && isRegion ? '截图完成后可继续框选' : '正在生成截图…'}
          </span>}
          {textOnly && <span className="file-annotation-capture-pending" role="status">仅文字与定位</span>}
          <div className="file-annotation-popover-actions">
            {editingId && editingDraft.isRegion && toolbar && kind === 'image' &&
              <button type="button" className="file-annotation-cancel file-annotation-mobile-delete" aria-label="删除批注"
                title="删除批注" onClick={() => removeDraft(editingId)}><Trash2 size={15} aria-hidden="true" /></button>}
            <button type="button" className="file-annotation-cancel" onClick={cancelSelection}>{editingId ? '取消修改' : '取消'}</button>
            <button type="button" disabled={current.stale || !commentLength || commentLength > COMMENT_LIMIT || Boolean(current.queuedAdd)
              || (needsScreenshot && !current.capture && (!capturing || Boolean(editingId)))} onClick={() => addDraft(true)}>
              {current.queuedAdd ? '添加中…' : editingId ? '保存批注' : '添加批注'}
            </button>
          </div>
        </div>
      </section>}

      {visibleRegions.length > 0 &&
        <div ref={savedRegionsRef} className="file-annotation-saved-regions" role="group" aria-label="已批注的选区">
          {visibleRegions.map(draft => {
            const number = drafts.indexOf(draft) + 1;
            return <button key={draft.id} type="button"
              className="file-annotation-region-outline file-annotation-saved-region"
              data-highlighted={highlightedId === draft.id || undefined}
              {...link.handlers(draft.id)}
              aria-label={`编辑选区 ${number} 的批注`}
              aria-pressed={editingDraft?.id === draft.id}
              disabled={selecting || sending || (hasUnsavedComment && editingDraft?.id !== draft.id)}
              onClick={() => openDraftForEditing(draft.id)}>
              <span aria-hidden="true">{number}</span>
            </button>;
          })}
        </div>}
      {!sendInChat && listedDrafts.length > 0 && <div className="file-annotation-drafts" role="group" aria-label="待发送批注">
        {listedDrafts.map(draft => <div className="file-annotation-draft" key={draft.id}>
          {draft.capture?.images?.[1] && <img className="file-annotation-draft-thumbnail" src={draft.capture.images[1].data_url} alt="" decoding="async" loading="lazy" />}
          <div className="file-annotation-draft-content"><small>{targetLabel(draft.target)}</small>
            <span className="file-annotation-draft-label" title={draft.body}>{draft.body}</span></div>
          <button type="button" className="file-annotation-icon-button" disabled={sending} aria-label="编辑批注" title="编辑批注" onClick={() => editDraft(draft)}><Pencil size={15} /></button>
          <button type="button" className="file-annotation-icon-button" disabled={sending} aria-label="删除批注" title="删除批注" onClick={() => removeDraft(draft.id)}><Trash2 size={15} /></button>
        </div>)}
      </div>}

      {!sendInChat && drafts.length > 0 && supplement.trim() && (
        <p className="file-annotation-destination">本批补充说明：{supplement}</p>
      )}
      {!sendInChat && drafts.length > 0 && !(compactSend && (current || selecting)) && <div className="file-annotation-send-bar">
        {compactSend && error && <p className="file-annotation-error" role="alert">{error}</p>}
        {!compactSend && <button type="button" className="file-annotation-clear" disabled={sending} onClick={clearDrafts}>清除全部</button>}
        <span className="spacer" />
        <button type="button" disabled={sending || Boolean(editingDraftIDRef.current)}
          title={compactSend ? (source?.topic_name ? `发送至「${source.topic_name}」` : '发送至文件所在会话') : undefined}
          onClick={() => void send()}>
          <Send size={15} aria-hidden="true" />{sending ? progress : sendLabel}
        </button>
      </div>}
      {!sendInChat && !compactSend && error && (current || mode === 'off') && <p className="file-annotation-error" role="alert">{error}</p>}
      {!sendInChat && !compactSend && ((current && !toolbar) || drafts.length > 0) && <p className="file-annotation-destination">{source?.topic_name ? `发送至「${source.topic_name}」` : '发送至文件所在会话'}</p>}
      {!toolbar && mode === 'off' && <button type="button" className="file-annotation-keyboard-target"
        onClick={() => changeMode(kind === 'text' ? 'text' : kind === 'cells' ? 'cells' : 'whole')}>
        {kind === 'video' ? '用键盘批注当前帧' : kind === 'html' ? '添加当前可见页批注（键盘）' : '添加整段/整页批注（键盘）'}
      </button>}
      {isRegion && <div ref={dragOutlineRef} className="file-annotation-drag-outline" hidden aria-hidden="true" />}
      {showOutline && <div ref={outlineRef} className="file-annotation-region-outline" aria-hidden="true" />}
    </div>
  );
}
