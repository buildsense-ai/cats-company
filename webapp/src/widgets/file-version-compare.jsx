import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeftRight, Columns2, Download, FileText, X } from 'lucide-react';
import { attachmentFromContentBlock } from '../chat-attachment-drag';
import { alignHTMLPreview } from '../utils/html-preview-bridge';
import HTMLFilePreview from './html-file-preview';
import PwaDownloadLink from './pwa-download-link';
import LoadingState from './loading-state';
import { changedLines, versionText } from './file-version-diff';
import { comparisonPair } from './file-version-sources';
import './file-version-compare.css';

function ImageComparison({ before, after, mode, newer }) {
  const [position, setPosition] = useState(50);
  const [failed, setFailed] = useState(false);
  if (failed) return <p role="alert">图片加载失败，请检查原文件或重新选择。</p>;
  const edge = mode === 'before' ? 100 : mode === 'after' ? 0 : position;
  return <div className="cc-compare-images" style={{ '--cut': edge + '%' }}>
    <img src={before.src} alt={`原版本 ${before.file.name}`} aria-hidden={mode === 'after'} onError={() => setFailed(true)} />
    <img src={after.src} alt={`${newer} ${after.file.name}`} aria-hidden={mode === 'before'} onError={() => setFailed(true)} />
    {mode === 'compare' && <>
      <span className="cc-compare-line" aria-hidden="true"><ArrowLeftRight size={18} /></span>
      <input type="range" min="0" max="100" value={position} aria-label="拖动分隔线对比图片"
        aria-valuetext={`原版本 ${position}%，${newer} ${100 - position}%`}
        onChange={event => setPosition(Number(event.target.value))} />
    </>}
  </div>;
}

function HTMLComparison({ before, after, mode, newer }) {
  const container = useRef(null);
  const lastVisible = useRef(1);
  useLayoutEffect(() => {
    const frames = container.current.querySelectorAll('iframe');
    const next = mode === 'before' ? 0 : mode === 'after' ? 1 : null;
    if (next !== lastVisible.current) {
      alignHTMLPreview(frames[lastVisible.current], frames[1 - lastVisible.current]);
    }
    if (next !== null) lastVisible.current = next;
    // In split view, drive both pages from the one being read. Never relay
    // the follower's clamped position back over the reader's own scroll.
    const sync = event => {
      const i = lastVisible.current;
      if (mode === 'compare' && event.target === frames[i]) alignHTMLPreview(frames[i], frames[1 - i]);
    };
    const node = container.current;
    node.addEventListener('file-annotation-viewchange', sync);
    return () => node.removeEventListener('file-annotation-viewchange', sync);
  }, [mode]);
  return <div ref={container} className="cc-compare-html" data-mode={mode}>
    {[before, after].map((html, i) => <div key={i}
      onPointerEnter={() => { lastVisible.current = i; }}
      onFocus={() => { lastVisible.current = i; }}>
      <HTMLFilePreview html={html} annotatable comparisonTitle={i ? newer : '原版本'} />
    </div>)}
  </div>;
}

function TextComparison({ before, after, mode }) {
  const groups = useMemo(() => changedLines(before, after), [before, after]);
  if (mode !== 'compare') return <pre className="cc-compare-text">{mode === 'before' ? before : after}</pre>;
  if (!groups) return <p role="status">正文超过两万行，请切换版本分别查看。</p>;
  if (!groups.length) return <p role="status">两个版本的正文相同。</p>;
  return <pre className="cc-compare-text is-diff" aria-label="正文差异">
    {groups.map(({ type, lines }, index) => {
      const Tag = type === 'added' ? 'ins' : type === 'removed' ? 'del' : 'span';
      return <Tag key={index}>{lines.join('\n') || '\u00a0'}</Tag>;
    })}
  </pre>;
}

function DocumentComparison({ before, after, mode, newer, loadedText, current }) {
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const kind = before.kind;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setResult(null);
    Promise.all([before, after].map(entry => (
      typeof loadedText === 'string' && entry.src === current.src && ['html', 'text'].includes(kind)
        ? loadedText : versionText(entry, signal)
    ))).then(texts => {
      if (!signal.aborted) setResult({ texts });
    }, () => {
      if (!signal.aborted) setResult({ error: true });
      controller.abort();
    });
    return () => controller.abort();
  }, [before.src, after.src, current.src, loadedText, kind, attempt]);
  if (!result) return <LoadingState kind="document" label="正在读取两个版本" />;
  if (result.error) return <div role="alert">无法读取对比文件，请检查权限、文件大小或网络。
    <button type="button" onClick={() => setAttempt(value => value + 1)}>重试</button></div>;
  const View = kind === 'html' ? HTMLComparison : TextComparison;
  return <View before={result.texts[0]} after={result.texts[1]} mode={mode} newer={newer} />;
}

function Comparison({ pair, current, loadedText, onAddDraft, onReselect }) {
  const { before, after, bound } = pair;
  const [mode, setMode] = useState('compare');
  const [notice, setNotice] = useState('');
  const newer = bound ? '最新版本' : '新版本';
  const attachment = onAddDraft && attachmentFromContentBlock({ type: before.file.type, payload: before.file });
  const copyName = '原版-' + before.file.name;
  const office = before.kind === 'docx' || before.kind === 'pptx';
  const View = before.kind === 'image' ? ImageComparison : DocumentComparison;
  return <>
    <div className="cc-compare-controls">
      <div role="group" aria-label="查看版本">
        {[['before', '原版本'], ['after', newer], ['compare', '对比']].map(([value, label]) =>
          <button type="button" key={value} aria-pressed={mode === value}
            onClick={() => setMode(value)}>{label}</button>)}
      </div>
      {!bound && <button type="button" onClick={onReselect}>换个文件</button>}
    </div>
    <div className="cc-compare-names">
      <span title={before.file.name}>{before.displayName || `原 · ${before.file.name}`}</span>
      <span title={after.file.name}>{after.displayName || `新 · ${after.file.name}`}</span>
    </div>
    <div className="cc-compare-content" data-loading-region="">
      <View before={before} after={after} current={current} loadedText={loadedText} mode={mode} newer={newer} />
    </div>
    <footer>
      <span role="status">{notice || (office ? '仅比较已保存的正文和表格文字' : '')}</span>
      <PwaDownloadLink download={copyName} href={before.src}
        title="下载原版副本" aria-label="下载原版副本" rel="noopener noreferrer" target="_blank">
        <Download size={16} aria-hidden="true" />{!attachment && '下载原版副本'}
      </PwaDownloadLink>
      {attachment && <button type="button" onClick={() => setNotice(onAddDraft(attachment, before.topic))}>
        原版加入草稿
      </button>}
    </footer>
  </>;
}

const timeFormat = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
function ComparisonDialog({ model, loadedText, onAddDraft, onClose }) {
  const ref = useRef(null);
  const [selectedKey, setSelectedKey] = useState('');
  const { current, choices } = model;
  const pair = comparisonPair(model, selectedKey);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (dialog.showModal) dialog.showModal();
    else dialog.setAttribute('open', '');
    return () => dialog.close?.();
  }, []);
  useLayoutEffect(() => {
    ref.current.querySelector('[aria-pressed="true"], .cc-compare-options button')?.focus();
  }, [pair?.before.key, pair?.after.key]);
  return createPortal(<dialog ref={ref} className="cc-version-dialog" aria-label="版本对比"
    data-choosing={!pair || undefined}
    onCancel={event => { event.preventDefault(); onClose(); }}
    onKeyDown={event => {
      event.stopPropagation();
      if (event.key === 'Escape') { event.preventDefault(); onClose(); }
    }}>
    <header>
      <h2>{pair ? '版本对比' : current.displayName ? '选择批注截图' : '选择同一会话中的文件'}</h2>
      <button type="button" aria-label="关闭对比" onClick={onClose}><X size={18} /></button>
    </header>
    {pair ? <Comparison key={pair.before.key + pair.after.key} pair={pair} current={current}
      loadedText={loadedText} onAddDraft={onAddDraft} onReselect={() => setSelectedKey('')} />
      : <>
        <p>{current.displayName ? `与「${current.displayName}」对比` : `与「${current.file.name}」对比，按发送顺序区分新旧。`}</p>
        <div className="cc-compare-options">
          {choices.map(entry => {
            const date = new Date(entry.created);
            return <button key={entry.key} type="button" onClick={() => setSelectedKey(entry.key)}>
              {entry.kind === 'image' ? <img src={entry.src} loading="lazy" alt="" /> : <FileText size={18} />}
              <span>{entry.displayName || entry.file.name}</span>
              {!entry.displayName && <small>{Number.isFinite(date.getTime()) ? timeFormat.format(date) : `消息 ${entry.id}`} · 附件 {entry.index + 1}</small>}
            </button>;
          })}
        </div>
      </>}
  </dialog>, document.body);
}

export default function FileVersionCompare({ model, loadedText, onAddDraft, gallery }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef(null);
  return <>
    <button type="button" className={`cc-version-open${gallery ? ' is-gallery' : ''}`} ref={trigger}
      aria-label="对比版本" title="对比版本" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <Columns2 size={17} aria-hidden="true" /><span>对比</span>
    </button>
    {open && <ComparisonDialog model={model} loadedText={loadedText} onAddDraft={onAddDraft}
      onClose={() => { setOpen(false); trigger.current?.focus({ preventScroll: true }); }} />}
  </>;
}
