import React, { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, X } from 'lucide-react';
import useDialogBehavior from '../utils/use-dialog-behavior';

export const TableReadingContext = React.createContext(null);

function tableKey(scroller, reading) {
  const row = scroller.closest('[data-search-message-id]');
  if (!reading || !row) return;
  const index = [...row.querySelectorAll('.oc-table-scroll')].indexOf(scroller);
  return JSON.stringify([reading.key, row.dataset.searchMessageId, index]);
}

function rememberTable(scroller, reading) {
  const key = tableKey(scroller, reading);
  if (!key) return;
  const { positions, wideTables } = reading;
  if (wideTables) {
    wideTables.delete(key);
    if (scroller.classList.contains('is-wide')) wideTables.add(key);
    if (wideTables.size > 64) wideTables.delete(wideTables.values().next().value);
  }
  scroller.scrollLeft = positions.get(key) ?? 0;
  const save = () => {
    positions.delete(key);
    if (scroller.scrollLeft) positions.set(key, scroller.scrollLeft);
    if (positions.size > 64) positions.delete(positions.keys().next().value);
  };
  scroller.addEventListener('scroll', save);
  return () => scroller.removeEventListener('scroll', save);
}

// Measure the full frame, independent of the space reserved for the expand
// button. Otherwise a formerly wide table can stay wide after a resize.
function observeTable(scroller, expanded = false, rail = null) {
  const table = scroller.querySelector('table');
  const first = table?.rows[0]?.cells[0];
  if (!first) return;
  const frame = scroller.parentElement;
  let viewport = frame.parentElement;
  while (rail && viewport && !/auto|scroll/.test(getComputedStyle(viewport).overflowY)) {
    viewport = viewport.parentElement;
  }
  const showEdges = (left, max) => {
    if (rail && !rail.hidden) rail.value = String(left);
    scroller.classList.toggle('has-left', left > 1);
    scroller.classList.toggle('has-right', max - left > 1);
  };
  const updateEdges = () => showEdges(scroller.scrollLeft, scroller.scrollWidth - scroller.clientWidth);
  const update = () => {
    const available = frame.clientWidth;
    const wide = available > 0 && table.offsetWidth > available + 1;
    scroller.classList.toggle('is-wide', wide);
    // is-wide reserves space for the expand button. Read the resulting sizes
    // together before changing sticky cells or the scrollbar.
    const width = scroller.clientWidth;
    const fullWidth = scroller.scrollWidth;
    const max = fullWidth - width;
    const left = scroller.scrollLeft;
    const firstWidth = first.offsetWidth;
    // A short identifier can occupy a little more than a third on phones.
    const pinned = wide && (firstWidth <= width / 3 ||
      (width < 420 && firstWidth <= width * 0.42 && width - firstWidth >= 148));
    const showRail = rail && wide && max > 1 &&
      table.offsetHeight > Math.min(window.innerHeight, viewport?.clientHeight || Infinity);
    const followBottom = showRail && rail.hidden && viewport && viewport.scrollTop > 0 &&
      viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop < 2;
    scroller.classList.toggle('is-pinned', pinned);
    scroller.style.scrollPaddingInlineStart = pinned ? firstWidth + 'px' : '';
    if (wide || expanded) scroller.tabIndex = 0;
    else scroller.removeAttribute('tabindex');
    if (rail) {
      rail.hidden = !showRail;
      if (showRail) {
        rail.max = String(max);
        rail.style.setProperty('--oc-thumb', Math.max(24, width ** 2 / fullWidth) + 'px');
      }
    }
    showEdges(left, max);
    if (followBottom) viewport.scrollTop = viewport.scrollHeight;
  };
  update();
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
  [frame, table, first].forEach(node => observer?.observe(node));
  if (rail && viewport) observer?.observe(viewport);
  if (rail) window.addEventListener('resize', update);
  scroller.addEventListener('scroll', updateEdges, { passive: true });
  return () => {
    observer?.disconnect();
    if (rail) window.removeEventListener('resize', update);
    scroller.removeEventListener('scroll', updateEdges);
  };
}

function TableDialog({ source, onClose, returnFocusRef }) {
  const dialog = useRef(null);
  const viewport = useRef(null);
  const [rowName, setRowName] = useState('');
  const identifyRow = event => {
    const box = viewport.current;
    const cell = event.target.closest('tbody tr')?.cells[0];
    const name = cell && box.scrollLeft > 0 && !box.classList.contains('is-pinned')
      ? cell.textContent.trim() : '';
    setRowName(previous => previous === name ? '' : name);
  };
  const table = source.querySelector('table');
  useLayoutEffect(() => {
    // Keep the original selection, quote offsets and scroll position intact.
    const box = viewport.current;
    box.replaceChildren(table.cloneNode(true));
    const disconnect = observeTable(box, true);
    box.scrollLeft = source.scrollLeft;
    return disconnect;
  }, [source, table]);
  useDialogBehavior(dialog, { onClose, returnFocusRef, initialFocusRef: viewport });

  return createPortal(
    <div className="oc-modal-overlay" onClick={event => {
      event.stopPropagation();
      if (event.target === event.currentTarget) onClose();
    }}>
      <section className="oc-table-dialog" role="dialog" aria-modal="true" aria-label="表格预览" ref={dialog}>
        <header className="oc-modal-header">
          <h3>表格</h3>
          {rowName ? <span className="oc-table-row-name" title={rowName}>{rowName}</span> :
          <span>{table.tBodies[0]?.rows.length ?? 0} 行 · {table.rows[0].cells.length} 列</span>}
          <button type="button" className="oc-modal-close" aria-label="关闭表格预览" onClick={onClose}>
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        <div className="oc-markdown">
          <div className="oc-table-scroll" ref={viewport} tabIndex={0} role="group" aria-label="表格内容"
            onClick={identifyRow} onScroll={() => { if (rowName) setRowName(''); }} />
        </div>
      </section>
    </div>,
    document.body,
  );
}

function TableControl({ scroller }) {
  const reading = React.useContext(TableReadingContext);
  const trigger = useRef(null);
  const rail = useRef(null);
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => {
    // Restore only after is-wide has reserved room for the expand button.
    const disconnect = observeTable(scroller, false, rail.current);
    const forget = rememberTable(scroller, reading);
    return () => {
      forget?.();
      disconnect();
    };
  }, [scroller, reading]);
  return <>
    <button type="button" className="oc-table-expand" ref={trigger} aria-haspopup="dialog"
      title="放大表格" aria-label="放大表格" onClick={event => {
        event.stopPropagation();
        setExpanded(true);
      }}>
      <Maximize2 size={16} aria-hidden="true" />
    </button>
    <input ref={rail} type="range" min="0" step="1" hidden className="oc-table-rail" aria-label="横向滚动表格"
      onInput={event => { scroller.scrollLeft = event.currentTarget.valueAsNumber; }} />
    {expanded && <TableDialog source={scroller} onClose={() => setExpanded(false)} returnFocusRef={trigger} />}
  </>;
}

// Both message bodies and structured text blocks use the same sanitized HTML.
// During a reveal the DOM is replaced every tick. Attach controls only once
// the table is stable, outside the scroll area and without adding text nodes.
export default function ChatMarkdown({ className, html, revealing = false }) {
  const root = useRef(null);
  const reading = React.useContext(TableReadingContext);
  const [tables, setTables] = useState(null);
  const settled = !revealing && html.includes('oc-table-frame') ? html : null;
  useLayoutEffect(() => {
    const boxes = settled ? [...root.current.querySelectorAll('.oc-table-frame > .oc-table-scroll')] : null;
    // Reserve the expand button before the timeline measures its scroll height.
    // observeTable still checks the actual width on every mount and resize.
    if (boxes && reading?.wideTables?.size) {
      for (const box of boxes) {
        if (reading.wideTables.has(tableKey(box, reading))) box.classList.add('is-wide');
      }
    }
    setTables(boxes);
  }, [settled, reading]);
  return <>
    <div className={className} ref={root} dangerouslySetInnerHTML={{ __html: html }} />
    {tables?.map((box, index) => createPortal(<TableControl scroller={box} />, box.parentElement, index))}
  </>;
}
