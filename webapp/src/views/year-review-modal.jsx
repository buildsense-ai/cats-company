import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BookMarked,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Eye,
  EyeOff,
  FolderKanban,
  Laptop,
  RotateCcw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { api } from '../api';
import Avatar from '../widgets/avatar';
import useDialogBehavior from '../utils/use-dialog-behavior';
import {
  DEFAULT_YEAR_REVIEW_YEAR,
  archetypeSealChars,
  buildExecutionBreakdown,
  buildMonthlyHorizonGeometry,
  buildShareSummaryText,
  buildYearReviewActs,
  countRedactedTitles,
  drawYearReviewPosterOnCanvas,
  normalizeYearReview,
  renderYearReviewPosterBlob,
} from '../utils/year-review';
import '../css/year-review.css';

function prefersMotion() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: no-preference)').matches;
}

function isElementVisibleInContainer(container, element) {
  if (!container || !element) return false;
  const containerRect = container.getBoundingClientRect();
  if (containerRect.width <= 0 || containerRect.height <= 0) {
    return true;
  }
  const elementRect = element.getBoundingClientRect();
  if (elementRect.width <= 0 || elementRect.height <= 0) {
    return false;
  }
  return (
    elementRect.top >= containerRect.top - 1
    && elementRect.bottom <= containerRect.bottom + 1
    && elementRect.left >= containerRect.left - 1
    && elementRect.right <= containerRect.right + 1
  );
}

function AnimatedNumber({ value, active = true }) {
  const target = Math.max(0, Number(value) || 0);
  const [display, setDisplay] = useState(target);

  useEffect(() => {
    setDisplay(target);
    if (!active || target === 0 || !prefersMotion()) {
      return undefined;
    }
    let rafId = 0;
    const duration = 560;
    const startTime = performance.now();
    const startVal = Math.max(0, Math.floor(target * 0.16));
    setDisplay(startVal);

    const tick = (now) => {
      const elapsed = Math.min(1, (now - startTime) / duration);
      const eased = 1 - (2 ** (-10 * elapsed));
      const current = elapsed >= 0.995
        ? target
        : Math.round(startVal + (target - startVal) * eased);
      setDisplay(current);
      if (elapsed < 1) {
        rafId = window.requestAnimationFrame(tick);
      }
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [active, target]);

  return <>{display}</>;
}

const ASTROLABE_TICKS = Array.from({ length: 72 }, (_, idx) => {
  const deg = idx * 5;
  const rad = ((deg - 90) * Math.PI) / 180;
  const outerR = 104;
  const innerR = idx % 6 === 0 ? 94 : (idx % 2 === 0 ? 98.5 : 100.5);
  return {
    key: deg,
    major: idx % 6 === 0,
    x1: Number((120 + Math.cos(rad) * innerR).toFixed(2)),
    y1: Number((120 + Math.sin(rad) * innerR).toFixed(2)),
    x2: Number((120 + Math.cos(rad) * outerR).toFixed(2)),
    y2: Number((120 + Math.sin(rad) * outerR).toFixed(2)),
  };
});

function SymbiosisAstrolabe({ review }) {
  const companionSpan = Math.max(1, Math.min(365, review.companionDays || 1));
  const activePct = review.mode === 'full'
    ? Math.min(96, Math.max(14, Math.round((review.activeDays / companionSpan) * 100)))
    : 22;
  const streakPct = review.mode === 'full'
    ? Math.min(76, Math.max(10, Math.round((review.longestStreakDays / 45) * 100)))
    : 14;

  const activeEndRad = ((-90 + (activePct / 100) * 360) * Math.PI) / 180;
  const satX = Number((120 + Math.cos(activeEndRad) * 84).toFixed(2));
  const satY = Number((120 + Math.sin(activeEndRad) * 84).toFixed(2));

  return (
    <div className="cc-yr-astrolabe-frame">
      <div className="cc-yr-astrolabe-stage">
        <svg
          className="cc-yr-astrolabe-svg"
          viewBox="0 0 240 240"
          aria-hidden="true"
        >
          <g className="cc-yr-astrolabe-reticle">
            <line x1="120" y1="12" x2="120" y2="228" />
            <line x1="12" y1="120" x2="228" y2="120" />
            <circle cx="120" cy="120" r="106" />
            <circle cx="120" cy="120" r="84" className="is-dashed" />
            <circle cx="120" cy="120" r="64" />
          </g>

          <g className="cc-yr-astrolabe-dial">
            {ASTROLABE_TICKS.map((t) => (
              <line
                key={t.key}
                x1={t.x1}
                y1={t.y1}
                x2={t.x2}
                y2={t.y2}
                className={t.major ? 'is-major' : undefined}
              />
            ))}
          </g>

          <circle
            cx="120"
            cy="120"
            r="84"
            pathLength="100"
            className="cc-yr-orbit-arc is-primary"
            transform="rotate(-90 120 120)"
            style={{ '--arc-fill': activePct }}
          />
          <circle
            cx="120"
            cy="120"
            r="64"
            pathLength="100"
            className="cc-yr-orbit-arc is-secondary"
            transform="rotate(-54 120 120)"
            style={{ '--arc-fill': streakPct }}
          />

          <circle cx={satX} cy={satY} r="4.2" className="cc-yr-orbit-node" />
          <circle cx={satX} cy={satY} r="8.5" className="cc-yr-orbit-halo" />
        </svg>

        <div className="cc-yr-astrolabe-core">
          {review.topPartner ? (
            <Avatar
              name={review.topPartner.displayName}
              src={review.topPartner.avatarUrl}
              size={58}
              identityFallback
            />
          ) : (
            <span className="cc-yr-astrolabe-monogram">CC</span>
          )}
        </div>
      </div>

      <div className="cc-yr-astrolabe-caption">
        {review.mode === 'full' ? (
          <>
            <span>CO-OP {review.activeDays}D</span>
            <span aria-hidden="true">·</span>
            <span>STREAK {review.longestStreakDays}D</span>
            {review.execution.authorizedDevices > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span>NODES 0{review.execution.authorizedDevices}</span>
              </>
            )}
          </>
        ) : (
          <>
            <span>COMPANION {review.companionDays}D</span>
            <span aria-hidden="true">·</span>
            <span>STANDBY READY</span>
          </>
        )}
      </div>
    </div>
  );
}

function MonthlyHorizonSvg({ monthlyActiveDays, busiestMonth, activeMonth }) {
  const geo = useMemo(
    () => buildMonthlyHorizonGeometry(monthlyActiveDays, 624, 112),
    [monthlyActiveDays],
  );
  const peakPoint = busiestMonth >= 1 && busiestMonth <= 12 ? geo.points[busiestMonth - 1] : null;
  const selectedPoint = activeMonth >= 1 && activeMonth <= 12 ? geo.points[activeMonth - 1] : null;

  return (
    <svg
      className="cc-yr-horizon-svg"
      viewBox="0 0 624 112"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="cc-yr-horizon-wash" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--yr-accent)" stopOpacity="0.22" />
          <stop offset="100%" stopColor="var(--yr-accent)" stopOpacity="0.01" />
        </linearGradient>
      </defs>
      {[24, 50, 76, 104].map((gy) => (
        <line key={gy} x1="8" y1={gy} x2="616" y2={gy} className="cc-yr-horizon-guide" />
      ))}
      {geo.areaPath && (
        <path d={geo.areaPath} fill="url(#cc-yr-horizon-wash)" className="cc-yr-horizon-area" />
      )}
      {geo.linePath && (
        <path
          d={geo.linePath}
          pathLength="100"
          fill="none"
          className="cc-yr-horizon-line"
        />
      )}
      {selectedPoint && (
        <line
          x1={selectedPoint.x}
          y1="10"
          x2={selectedPoint.x}
          y2={geo.bottomY}
          className="cc-yr-horizon-cursor"
        />
      )}
      {peakPoint && peakPoint.days > 0 && (
        <circle cx={peakPoint.x} cy={Math.max(8, peakPoint.y - 4)} r="3.6" className="cc-yr-horizon-peak" />
      )}
    </svg>
  );
}

function ExecutionTopologyPlate({ execution, executionItems, connectedChannels = [], active }) {
  const hasToolCalls = execution.totalToolCalls > 0;
  const total = Math.max(1, execution.totalToolCalls || 1);
  const rings = executionItems.slice(0, 4).map((item, idx) => ({
    ...item,
    radius: 86 - idx * 14,
    pct: Math.min(94, Math.max(10, Math.round((item.count / total) * 100))),
    rotate: -90 + idx * 18,
  }));
  const centerValue = hasToolCalls
    ? execution.totalToolCalls
    : (connectedChannels.length > 0 ? connectedChannels.length : execution.authorizedDevices);
  const centerLabel = hasToolCalls
    ? '授权执行总计'
    : (connectedChannels.length > 0 ? '随身入口已连通' : '有效授权环境');

  return (
    <div className="cc-yr-topology-plate">
      <div className="cc-yr-topology-dial">
        <svg className="cc-yr-topology-svg" viewBox="0 0 212 212" aria-hidden="true">
          <line x1="106" y1="10" x2="106" y2="202" className="cc-yr-topology-axis" />
          <line x1="10" y1="106" x2="202" y2="106" className="cc-yr-topology-axis" />
          {hasToolCalls ? rings.map((ring) => (
            <g key={ring.id}>
              <circle cx="106" cy="106" r={ring.radius} className="cc-yr-topology-track" />
              <circle
                cx="106"
                cy="106"
                r={ring.radius}
                pathLength="100"
                transform={`rotate(${ring.rotate} 106 106)`}
                className={`cc-yr-topology-arc tone-${ring.tone}`}
                style={{ '--arc-fill': ring.pct }}
              />
            </g>
          )) : (
            <circle cx="106" cy="106" r="76" className="cc-yr-topology-standby" />
          )}
        </svg>
        <div className="cc-yr-topology-center">
          <span className="cc-yr-topology-total">
            <AnimatedNumber value={centerValue} active={active} />
          </span>
          <span className="cc-yr-topology-unit">{centerLabel}</span>
        </div>
      </div>

      <div className="cc-yr-topology-caption">
        <span>
          {execution.authorizedDevices > 0
            ? `${execution.authorizedDevices} 台有效授权环境`
            : '当前无有效授权环境'}
        </span>
        {execution.remoteTargetCalls > 0 && (
          <>
            <span aria-hidden="true">·</span>
            <span>跨端调度 {execution.remoteTargetCalls} 次</span>
          </>
        )}
        {!hasToolCalls && execution.remoteTargetCalls === 0 && (
          <>
            <span aria-hidden="true">·</span>
            <span>本年度暂无工具调用</span>
          </>
        )}
      </div>
    </div>
  );
}

function PosterPreviewCanvas({ review, active }) {
  const canvasRef = useRef(null);
  const frameRef = useRef(null);
  const [hasActivated, setHasActivated] = useState(Boolean(active));
  const [themeRevision, setThemeRevision] = useState(0);

  useEffect(() => {
    if (active) setHasActivated(true);
  }, [active]);

  useEffect(() => {
    if (!hasActivated || typeof MutationObserver === 'undefined' || typeof document === 'undefined') {
      return undefined;
    }
    const observer = new MutationObserver(() => {
      setThemeRevision((n) => n + 1);
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-liquid-variant', 'data-tide'],
    });
    return () => observer.disconnect();
  }, [hasActivated]);

  useEffect(() => {
    if (!hasActivated || !canvasRef.current || !review) return;
    drawYearReviewPosterOnCanvas(canvasRef.current, review, { scale: 2 });
  }, [hasActivated, review, themeRevision]);

  const handlePointerMove = useCallback((event) => {
    if (!frameRef.current || !prefersMotion()) return;
    const rect = frameRef.current.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const nx = (event.clientX - rect.left) / rect.width - 0.5;
    const ny = (event.clientY - rect.top) / rect.height - 0.5;
    frameRef.current.style.setProperty('--yr-tilt-x', `${(-ny * 5).toFixed(2)}deg`);
    frameRef.current.style.setProperty('--yr-tilt-y', `${(nx * 5).toFixed(2)}deg`);
  }, []);

  const handlePointerLeave = useCallback(() => {
    if (!frameRef.current) return;
    frameRef.current.style.setProperty('--yr-tilt-x', '0deg');
    frameRef.current.style.setProperty('--yr-tilt-y', '0deg');
  }, []);

  return (
    <div
      ref={frameRef}
      className="cc-yr-print-mat"
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
    >
      <div className="cc-yr-print-sheet">
        <canvas
          ref={canvasRef}
          className="cc-yr-poster-canvas"
          aria-label={`${review.year} 年度典藏工作年鉴脱敏分享印张预览`}
        />
      </div>
    </div>
  );
}

export default function YearReviewModal({
  year = DEFAULT_YEAR_REVIEW_YEAR,
  onClose,
  onStartTask,
  returnFocusRef,
}) {
  const dialogRef = useRef(null);
  const touchStartRef = useRef(null);
  const prevActIdRef = useRef(null);
  const lastFocusedInDialogRef = useRef(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [rawReview, setRawReview] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [privacyMode, setPrivacyMode] = useState('personal');
  const [selectedMonth, setSelectedMonth] = useState(0);
  const [activeActIndex, setActiveActIndex] = useState(0);
  const [feedback, setFeedback] = useState('');
  const [exporting, setExporting] = useState(false);

  useDialogBehavior(dialogRef, { onClose, returnFocusRef, initialFocus: 'heading' });

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    setActiveActIndex(0);
    api.getYearReview(year, { signal: controller.signal })
      .then((payload) => {
        if (controller.signal.aborted) return;
        setRawReview(payload);
        setSelectedMonth(0);
        setActiveActIndex(0);
        setLoading(false);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(err?.message || '年度总结暂时无法读取，请稍后重试。');
        setLoading(false);
      });
    return () => controller.abort();
  }, [year, attempt]);

  const review = useMemo(() => (rawReview ? normalizeYearReview(rawReview) : null), [rawReview]);
  const acts = useMemo(() => buildYearReviewActs(review), [review]);
  const safeActIndex = Math.min(activeActIndex, Math.max(0, acts.length - 1));
  const activeAct = acts[safeActIndex] || acts[0];
  const currentActId = !loading && !error && review ? activeAct?.id : null;

  useLayoutEffect(() => {
    if (!currentActId) {
      prevActIdRef.current = null;
      return;
    }
    const prevActId = prevActIdRef.current;
    prevActIdRef.current = currentActId;
    if (!prevActId || prevActId === currentActId) {
      return;
    }
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (dialog.scrollTop > 0) {
      dialog.scrollTop = 0;
    }
    const incomingSpread = dialog.querySelector(`[data-yr-spread="${currentActId}"]`);
    if (incomingSpread && incomingSpread.scrollTop > 0) {
      incomingSpread.scrollTop = 0;
    }

    const active = document.activeElement;
    const prior = lastFocusedInDialogRef.current;
    const activeInsideDialog = Boolean(active && active !== document.body && dialog.contains(active));
    const activeScrolledOut = activeInsideDialog && (
      !isElementVisibleInContainer(dialog, active)
      || Boolean(incomingSpread?.contains(active) && !isElementVisibleInContainer(incomingSpread, active))
    );
    const activeHiddenOrDisabled = !activeInsideDialog
      || Boolean(active.closest('[inert], [aria-hidden="true"]'))
      || active.matches(':disabled')
      || activeScrolledOut;
    const rovingChapterTab = activeInsideDialog
      && active.matches('[data-yr-tab]')
      && active.getAttribute('data-yr-tab') !== currentActId;
    const dialogOwnedFocusBeforeTurn = activeInsideDialog
      || Boolean(prior && dialog.contains(prior));

    if (dialogOwnedFocusBeforeTurn && (activeHiddenOrDisabled || rovingChapterTab)) {
      const nextFocusTarget = dialog.querySelector(`button[data-yr-tab="${currentActId}"]`)
        || incomingSpread?.querySelector('h3')
        || dialog.querySelector('#year-review-dialog-title')
        || dialog;
      nextFocusTarget?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      nextFocusTarget?.focus({ preventScroll: true });
    }
  }, [currentActId]);

  const executionItems = useMemo(
    () => (review ? buildExecutionBreakdown(review.execution) : []),
    [review],
  );
  const sealChars = useMemo(
    () => archetypeSealChars(review?.archetype?.id),
    [review?.archetype?.id],
  );
  const redactedCount = useMemo(() => countRedactedTitles(review), [review]);
  const isRedacted = privacyMode === 'redacted';

  const handleDialogKeyDown = useCallback((event) => {
    if (
      acts.length <= 1
      || event.defaultPrevented
      || event.altKey
      || event.ctrlKey
      || event.metaKey
    ) {
      return;
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      setActiveActIndex((idx) => Math.min(acts.length - 1, idx + 1));
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      setActiveActIndex((idx) => Math.max(0, idx - 1));
    }
  }, [acts.length]);

  const handleStageTouchStart = useCallback((event) => {
    if (acts.length <= 1 || event.touches.length !== 1) return;
    touchStartRef.current = {
      x: event.touches[0].clientX,
      y: event.touches[0].clientY,
    };
  }, [acts.length]);

  const handleStageTouchEnd = useCallback((event) => {
    if (acts.length <= 1 || !touchStartRef.current || event.changedTouches.length !== 1) return;
    const dx = event.changedTouches[0].clientX - touchStartRef.current.x;
    const dy = event.changedTouches[0].clientY - touchStartRef.current.y;
    touchStartRef.current = null;
    if (Math.abs(dx) < 48 || Math.abs(dx) < Math.abs(dy) * 1.25) return;
    if (dx < 0) {
      setActiveActIndex((idx) => Math.min(acts.length - 1, idx + 1));
    } else {
      setActiveActIndex((idx) => Math.max(0, idx - 1));
    }
  }, [acts.length]);

  const handleCopySummary = useCallback(async () => {
    if (!review) return;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(buildShareSummaryText(review));
      setFeedback('已复制脱敏分享摘要');
    } catch {
      setFeedback('当前环境不支持自动复制，请点击「保存分享长图」导出脱敏图片');
    }
  }, [review]);

  const handleExportPoster = useCallback(async () => {
    if (!review || exporting) return;
    setExporting(true);
    setFeedback('');
    try {
      const blob = await renderYearReviewPosterBlob(review);
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = `catsco-${review.year}-work-summary.png`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
      setFeedback('已导出脱敏分享长图');
    } catch (err) {
      setFeedback(err?.message || '导出分享长图失败，请稍后重试');
    } finally {
      setExporting(false);
    }
  }, [exporting, review]);

  const handleStartFirstTask = useCallback(() => {
    onStartTask?.();
    onClose?.();
  }, [onClose, onStartTask]);

  const maxMonthActive = useMemo(
    () => Math.max(1, ...(review?.monthlyActiveDays || [1])),
    [review],
  );
  const activeMonth = useMemo(() => {
    if (selectedMonth >= 1 && selectedMonth <= 12) return selectedMonth;
    if (review?.busiestMonth >= 1 && review?.busiestMonth <= 12) return review.busiestMonth;
    return 1;
  }, [review?.busiestMonth, selectedMonth]);

  const progressRatio = acts.length > 1
    ? ((safeActIndex + 1) / acts.length).toFixed(4)
    : '1';

  return (
    <div
      className={`cc-yr-overlay${isRedacted ? ' is-redacted' : ''}`}
      data-privacy-mode={isRedacted ? 'redacted' : 'personal'}
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        className={`cc-yr-dialog${review?.mode === 'full' && !loading && !error ? ' is-full-deck' : ''}`}
        role="dialog"
        tabIndex={-1}
        aria-modal="true"
        aria-labelledby="year-review-dialog-title"
        data-active-act={!loading && !error && review ? activeAct.id : undefined}
        onFocusCapture={(event) => {
          lastFocusedInDialogRef.current = event.target;
        }}
        onKeyDown={handleDialogKeyDown}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="cc-yr-header">
          <div className="cc-yr-header-top">
            <div className="cc-yr-header-titles">
              <h2 id="year-review-dialog-title" tabIndex={-1} className="cc-dialog-reading-focus cc-yr-title">
                {review?.year || year} 年度工作总结
              </h2>
              <p className="cc-yr-subtitle">
                {review
                  ? (review.joinedAt
                    ? `自 ${review.joinedAt} 起的工作台协作档案 · ${review.displayName}`
                    : `CatsCo 年度协作档案 · ${review.displayName}`)
                  : '正在整理本年度工作台协作记录'}
              </p>
            </div>

            {!loading && !error && review && acts.length > 1 && (
              <nav className="cc-yr-chapter-nav" aria-label="年度画册章节">
                {acts.map((actItem, idx) => {
                  const isCurrent = idx === safeActIndex;
                  return (
                    <button
                      key={actItem.id}
                      type="button"
                      className={`cc-yr-chapter-tab${isCurrent ? ' is-active' : ''}`}
                      data-yr-tab={actItem.id}
                      aria-current={isCurrent ? 'step' : undefined}
                      onClick={() => setActiveActIndex(idx)}
                    >
                      <span>{actItem.label}</span>
                    </button>
                  );
                })}
              </nav>
            )}

            <div className="cc-yr-header-controls">
              {review?.mode === 'full' && (
                <div className="cc-yr-privacy-switch" role="group" aria-label="隐私展示模式">
                  <button
                    type="button"
                    className="cc-yr-privacy-btn"
                    data-privacy-mode="personal"
                    aria-pressed={!isRedacted}
                    onClick={() => setPrivacyMode('personal')}
                  >
                    <Eye size={14} strokeWidth={1.75} aria-hidden="true" />
                    <span>本人完整版</span>
                  </button>
                  <button
                    type="button"
                    className="cc-yr-privacy-btn"
                    data-privacy-mode="redacted"
                    aria-pressed={isRedacted}
                    onClick={() => setPrivacyMode('redacted')}
                  >
                    <EyeOff size={14} strokeWidth={1.75} aria-hidden="true" />
                    <span>脱敏分享版</span>
                  </button>
                </div>
              )}
              <button
                type="button"
                className="cc-yr-close-btn"
                onClick={onClose}
                aria-label="关闭年度工作总结"
              >
                <X size={18} strokeWidth={1.75} aria-hidden="true" />
              </button>
            </div>
          </div>

          {!loading && !error && review && acts.length > 1 && (
            <div className="cc-yr-progress-track" aria-hidden="true">
              <span
                className="cc-yr-progress-fill"
                style={{ transform: `scaleX(${progressRatio})` }}
              />
            </div>
          )}
        </header>

        <div
          className="cc-yr-stage-viewport"
          onTouchStart={handleStageTouchStart}
          onTouchEnd={handleStageTouchEnd}
          onScroll={(event) => {
            if (event.currentTarget.scrollLeft !== 0) {
              event.currentTarget.scrollLeft = 0;
            }
          }}
        >
          {loading && (
            <div className="cc-yr-state-box" role="status" aria-live="polite">
              <span className="cc-yr-loading-dial" aria-hidden="true" />
              <span>正在汇总 {year} 年度的协作与交付记录…</span>
            </div>
          )}

          {!loading && error && (
            <div className="cc-yr-state-box" role="alert">
              <span>{error}</span>
              <button
                type="button"
                className="cc-yr-btn-secondary"
                data-action="retry-year-review"
                onClick={() => setAttempt((n) => n + 1)}
              >
                <RotateCcw size={15} strokeWidth={1.75} aria-hidden="true" />
                <span>重试</span>
              </button>
            </div>
          )}

          {!loading && !error && review && (
            <div
              className="cc-yr-stage-track"
              style={{ '--yr-act-index': safeActIndex }}
            >
              {acts.map((actItem, actIdx) => {
                const isSpreadActive = actIdx === safeActIndex;
                const spreadInert = isSpreadActive ? undefined : '';

                if (actItem.id === 'cover') {
                  return (
                    <div
                      key="cover"
                      className={`cc-yr-spread${isSpreadActive ? ' is-active' : ''}`}
                      data-yr-spread="cover"
                      inert={spreadInert}
                      aria-hidden={!isSpreadActive || undefined}
                    >
                      <div className="cc-yr-lead">
                        <div className="cc-yr-cover-grid">
                          <div className="cc-yr-cover-narrative">
                            <div className="cc-yr-title-seal-row" data-yr-reveal="1">
                              <h3 className="cc-yr-archetype-title">{review.archetype.title}</h3>
                              <span className="cc-yr-archetype-crest" aria-hidden="true">
                                <svg viewBox="0 0 14 14" className="cc-yr-crest-icon">
                                  <circle cx="7" cy="7" r="5.5" />
                                  <circle cx="7" cy="7" r="2" className="is-fill" />
                                </svg>
                                <span>{sealChars[0]} · {sealChars[1]}</span>
                              </span>
                            </div>

                            {review.archetype.summary && (
                              <p className="cc-yr-archetype-summary" data-yr-reveal="2">
                                {review.archetype.summary}
                              </p>
                            )}

                            {(review.partnerNote || review.topPartner) && (
                              <div className="cc-yr-correspondence" data-yr-reveal="3">
                                {review.partnerNote && (
                                  <p className="cc-yr-note">{review.partnerNote}</p>
                                )}
                                {review.topPartner && (
                                  <div
                                    className="cc-yr-partner-signoff"
                                    aria-label={`主力工作搭档 ${review.topPartner.displayName}`}
                                  >
                                    <Avatar
                                      name={review.topPartner.displayName}
                                      src={review.topPartner.avatarUrl}
                                      size={30}
                                      identityFallback
                                    />
                                    <span className="cc-yr-partner-name">
                                      主力搭档 · {review.topPartner.displayName}
                                    </span>
                                    <span className="cc-yr-partner-turns">
                                      {review.topPartner.turns > 0
                                        ? `并肩响应 ${review.topPartner.turns} 回合`
                                        : '工作席位已就绪'}
                                    </span>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>

                          <div className="cc-yr-cover-plate" data-yr-reveal="2">
                            <SymbiosisAstrolabe review={review} />
                          </div>
                        </div>

                        {review.mode === 'full' ? (
                          <div className="cc-yr-metrics-strip" data-yr-reveal="4">
                            <div className="cc-yr-metric-cell">
                              <span className="cc-yr-metric-value">
                                <AnimatedNumber value={review.companionDays} active={isSpreadActive} />
                                <span className="cc-yr-metric-unit">天</span>
                              </span>
                              <span className="cc-yr-metric-label">相识同行</span>
                            </div>
                            <div className="cc-yr-metric-cell">
                              <span className="cc-yr-metric-value is-accent">
                                <AnimatedNumber value={review.activeDays} active={isSpreadActive} />
                                <span className="cc-yr-metric-unit">天</span>
                              </span>
                              <span className="cc-yr-metric-label">
                                并肩活跃（最长连续 {review.longestStreakDays} 天）
                              </span>
                            </div>
                            <div className="cc-yr-metric-cell">
                              <span className="cc-yr-metric-value">
                                <AnimatedNumber
                                  value={review.userMessages + review.partnerReplies}
                                  active={isSpreadActive}
                                />
                                <span className="cc-yr-metric-unit">次</span>
                              </span>
                              <span className="cc-yr-metric-label">全年协作往返</span>
                            </div>
                            <div className="cc-yr-metric-cell">
                              <span className="cc-yr-metric-value">
                                <AnimatedNumber
                                  value={review.execution.totalToolCalls}
                                  active={isSpreadActive}
                                />
                                <span className="cc-yr-metric-unit">次</span>
                              </span>
                              <span className="cc-yr-metric-label">授权工具执行</span>
                            </div>
                          </div>
                        ) : (
                          <div className="cc-yr-metrics-strip is-starter" data-yr-reveal="4">
                            <div className="cc-yr-metric-cell">
                              <span className="cc-yr-metric-value">
                                <AnimatedNumber value={review.companionDays} active={isSpreadActive} />
                                <span className="cc-yr-metric-unit">天</span>
                              </span>
                              <span className="cc-yr-metric-label">相识同行</span>
                            </div>
                            <div className="cc-yr-metric-cell">
                              <span className="cc-yr-metric-value">
                                {review.topPartner ? 1 : 0}
                                <span className="cc-yr-metric-unit">位</span>
                              </span>
                              <span className="cc-yr-metric-label">待命 AI 员工</span>
                            </div>
                            <div className="cc-yr-metric-cell">
                              <span className="cc-yr-metric-value">
                                24
                                <span className="cc-yr-metric-unit">h</span>
                              </span>
                              <span className="cc-yr-metric-label">随时响应任务与交付</span>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                }

                if (actItem.id === 'rhythm') {
                  return (
                    <div
                      key="rhythm"
                      className={`cc-yr-spread${isSpreadActive ? ' is-active' : ''}`}
                      data-yr-spread="rhythm"
                      inert={spreadInert}
                      aria-hidden={!isSpreadActive || undefined}
                    >
                      <section
                        className="cc-yr-section cc-yr-spread-section"
                        data-chapter="rhythm"
                        aria-labelledby="cc-yr-rhythm-heading"
                      >
                        <div className="cc-yr-section-head" data-yr-reveal="1">
                          <h3 id="cc-yr-rhythm-heading" className="cc-yr-section-title">
                            全年十二月协作节律
                          </h3>
                          {review.busiestMonth > 0 && (
                            <span className="cc-yr-section-meta">
                              {review.busiestMonth} 月最为忙碌
                            </span>
                          )}
                        </div>

                        <div className="cc-yr-horizon-plate" data-yr-reveal="2">
                          <div className="cc-yr-horizon-canvas">
                            <MonthlyHorizonSvg
                              monthlyActiveDays={review.monthlyActiveDays}
                              busiestMonth={review.busiestMonth}
                              activeMonth={activeMonth}
                            />
                            <div
                              className="cc-yr-month-chart"
                              role="group"
                              aria-label="1 至 12 月活跃天数与协作回合"
                            >
                              {review.monthlyActiveDays.map((days, index) => {
                                const monthNum = index + 1;
                                const turns = review.monthlyTurns[index] || 0;
                                const heightPct = days > 0
                                  ? Math.max(12, Math.round((days / maxMonthActive) * 100))
                                  : 5;
                                const isPeak = days > 0 && monthNum === review.busiestMonth;
                                const isSelected = monthNum === activeMonth;
                                return (
                                  <button
                                    key={monthNum}
                                    type="button"
                                    className={`cc-yr-month-col${isSelected ? ' is-selected' : ''}`}
                                    data-month={monthNum}
                                    aria-pressed={isSelected}
                                    aria-label={`${monthNum} 月：活跃 ${days} 天，共 ${turns} 回合${isPeak ? '，全年峰值' : ''}`}
                                    onClick={() => setSelectedMonth(monthNum)}
                                  >
                                    <span className="cc-yr-month-track" aria-hidden="true">
                                      <span
                                        className={`cc-yr-month-bar${days > 0 ? ' is-active' : ''}${isPeak ? ' is-peak' : ''}`}
                                        style={{ height: `${heightPct}%`, '--m-idx': index }}
                                      />
                                    </span>
                                    <span className="cc-yr-month-label" aria-hidden="true">
                                      {monthNum}月
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          <div className="cc-yr-month-readout" aria-live="polite">
                            <span className="cc-yr-month-readout-month">{activeMonth} 月</span>
                            <span>活跃 {review.monthlyActiveDays[activeMonth - 1] || 0} 天</span>
                            <span aria-hidden="true">·</span>
                            <span>共 {review.monthlyTurns[activeMonth - 1] || 0} 回合</span>
                            {(review.monthlyActiveDays[activeMonth - 1] || 0) > 0
                              && activeMonth === review.busiestMonth && (
                              <span className="cc-yr-month-readout-badge">全年峰值</span>
                            )}
                          </div>
                        </div>

                        <table className="cc-yr-month-table cc-yr-sr-only">
                          <caption>1 至 12 月活跃天数与协作回合明细</caption>
                          <thead>
                            <tr>
                              <th scope="col">月份</th>
                              <th scope="col">活跃天数</th>
                              <th scope="col">协作回合</th>
                            </tr>
                          </thead>
                          <tbody>
                            {review.monthlyActiveDays.map((days, index) => (
                              <tr key={index + 1}>
                                <th scope="row">{index + 1} 月</th>
                                <td>{days} 天</td>
                                <td>{review.monthlyTurns[index] || 0} 回合</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>

                        <div className="cc-yr-rhythm-facts" data-yr-reveal="3">
                          {review.peakWindow && (
                            <div className="cc-yr-rhythm-fact">
                              <span className="cc-yr-rhythm-fact-key">高频推进时段</span>
                              <span className="cc-yr-rhythm-fact-val">{review.peakWindow}</span>
                            </div>
                          )}
                          {review.lateNightDays > 0 && (
                            <div className="cc-yr-rhythm-fact">
                              <span className="cc-yr-rhythm-fact-key">深夜仍在并肩推进</span>
                              <span className="cc-yr-rhythm-fact-val">{review.lateNightDays} 天</span>
                            </div>
                          )}
                          {review.privateTasksCount > 0 && (
                            <div className="cc-yr-rhythm-fact">
                              <span className="cc-yr-rhythm-fact-key">独立任务会话</span>
                              <span className="cc-yr-rhythm-fact-val">{review.privateTasksCount} 项</span>
                            </div>
                          )}
                        </div>
                      </section>
                    </div>
                  );
                }

                if (actItem.id === 'execution') {
                  const execMetaLabel = review.execution.authorizedDevices > 0
                    ? `覆盖 ${review.execution.authorizedDevices} 个授权电脑环境`
                    : (review.execution.totalToolCalls > 0
                      ? `累计 ${review.execution.totalToolCalls} 次动手执行`
                      : (review.connectedChannels.length > 0
                        ? `已打通 ${review.connectedChannels.length} 个外部随身入口`
                        : '当前无有效授权环境'));
                  return (
                    <div
                      key="execution"
                      className={`cc-yr-spread${isSpreadActive ? ' is-active' : ''}`}
                      data-yr-spread="execution"
                      inert={spreadInert}
                      aria-hidden={!isSpreadActive || undefined}
                    >
                      <section
                        className="cc-yr-section cc-yr-spread-section"
                        data-chapter="execution"
                        aria-labelledby="cc-yr-exec-heading"
                      >
                        <div className="cc-yr-section-head" data-yr-reveal="1">
                          <h3 id="cc-yr-exec-heading" className="cc-yr-section-title">
                            授权执行印记
                          </h3>
                          <span className="cc-yr-section-meta">{execMetaLabel}</span>
                        </div>

                        <div className="cc-yr-exec-grid">
                          <div data-yr-reveal="2">
                            <ExecutionTopologyPlate
                              execution={review.execution}
                              executionItems={executionItems}
                              connectedChannels={review.connectedChannels}
                              active={isSpreadActive}
                            />
                          </div>

                          <div className="cc-yr-exec-ledger" data-yr-reveal="3">
                            {review.execution.totalToolCalls > 0 && (
                              <div className="cc-yr-stamp-bar" aria-hidden="true">
                                {executionItems.map((item) => (
                                  <div
                                    key={item.id}
                                    className={`cc-yr-stamp-segment tone-${item.tone}`}
                                    style={{
                                      width: `${Math.max(4, (item.count / review.execution.totalToolCalls) * 100)}%`,
                                    }}
                                  />
                                ))}
                              </div>
                            )}

                            <ul className="cc-yr-ledger-list">
                              {executionItems.map((item) => (
                                <li key={item.id} className="cc-yr-ledger-row">
                                  <span className="cc-yr-ledger-key">
                                    <span className={`cc-yr-swatch tone-${item.tone}`} aria-hidden="true" />
                                    <span>{item.label}</span>
                                  </span>
                                  <span className="cc-yr-ledger-leader" aria-hidden="true" />
                                  <span className="cc-yr-ledger-val">{item.count} 次</span>
                                </li>
                              ))}
                              {review.execution.totalToolCalls === 0 && (
                                <li className="cc-yr-ledger-row">
                                  <span className="cc-yr-ledger-key">
                                    <span>工具执行记录</span>
                                  </span>
                                  <span className="cc-yr-ledger-leader" aria-hidden="true" />
                                  <span className="cc-yr-ledger-val">本年暂无调用</span>
                                </li>
                              )}
                              {review.execution.remoteTargetCalls > 0 && (
                                <li className="cc-yr-ledger-row">
                                  <span className="cc-yr-ledger-key">
                                    <Laptop size={15} strokeWidth={1.75} aria-hidden="true" />
                                    <span>跨电脑远程调度</span>
                                  </span>
                                  <span className="cc-yr-ledger-leader" aria-hidden="true" />
                                  <span className="cc-yr-ledger-val">
                                    {review.execution.remoteTargetCalls} 次
                                  </span>
                                </li>
                              )}
                              {review.connectedChannels.length > 0 && (
                                <li className="cc-yr-ledger-row">
                                  <span className="cc-yr-ledger-key">
                                    <span>已打通外部随身入口</span>
                                  </span>
                                  <span className="cc-yr-ledger-leader" aria-hidden="true" />
                                  <span className="cc-yr-ledger-val">
                                    {review.connectedChannels.join(' · ')}
                                  </span>
                                </li>
                              )}
                            </ul>
                          </div>
                        </div>
                      </section>
                    </div>
                  );
                }

                if (actItem.id === 'archive') {
                  return (
                    <div
                      key="archive"
                      className={`cc-yr-spread${isSpreadActive ? ' is-active' : ''}`}
                      data-yr-spread="archive"
                      inert={spreadInert}
                      aria-hidden={!isSpreadActive || undefined}
                    >
                      <div className="cc-yr-archive-stack">
                        {review.chapters.has('deliverables') && (
                          <section
                            className="cc-yr-section"
                            data-chapter="deliverables"
                            aria-labelledby="cc-yr-deliv-heading"
                            data-yr-reveal="1"
                          >
                            <div className="cc-yr-section-head">
                              <h3 id="cc-yr-deliv-heading" className="cc-yr-section-title">
                                交付与修订记录
                              </h3>
                              {review.deliverables.projectsCount > 0 && (
                                <span className="cc-yr-section-meta">
                                  整理为 {review.deliverables.projectsCount} 个项目
                                </span>
                              )}
                            </div>
                            <ul className="cc-yr-ledger-list">
                              {review.deliverables.filesCount > 0 && (
                                <li className="cc-yr-ledger-row">
                                  <span className="cc-yr-ledger-key">往返交付文件与文档</span>
                                  <span className="cc-yr-ledger-leader" aria-hidden="true" />
                                  <span className="cc-yr-ledger-val">
                                    {review.deliverables.filesCount} 份
                                  </span>
                                </li>
                              )}
                              {review.deliverables.officeRevisions > 0 && (
                                <li className="cc-yr-ledger-row">
                                  <span className="cc-yr-ledger-key">
                                    本年最后在线修订的 Office 附件
                                  </span>
                                  <span className="cc-yr-ledger-leader" aria-hidden="true" />
                                  <span className="cc-yr-ledger-val">
                                    {review.deliverables.officeRevisions} 份
                                  </span>
                                </li>
                              )}
                              {review.deliverables.annotatedReviews > 0 && (
                                <li className="cc-yr-ledger-row">
                                  <span className="cc-yr-ledger-key">带批注精准修订</span>
                                  <span className="cc-yr-ledger-leader" aria-hidden="true" />
                                  <span className="cc-yr-ledger-val">
                                    {review.deliverables.annotatedReviews} 次
                                  </span>
                                </li>
                              )}
                              {review.deliverables.imagesCount > 0 && (
                                <li className="cc-yr-ledger-row">
                                  <span className="cc-yr-ledger-key">视觉与截图协作</span>
                                  <span className="cc-yr-ledger-leader" aria-hidden="true" />
                                  <span className="cc-yr-ledger-val">
                                    {review.deliverables.imagesCount} 张
                                  </span>
                                </li>
                              )}
                              {review.deliverables.voiceCount > 0 && (
                                <li className="cc-yr-ledger-row">
                                  <span className="cc-yr-ledger-key">语音交代工作</span>
                                  <span className="cc-yr-ledger-leader" aria-hidden="true" />
                                  <span className="cc-yr-ledger-val">
                                    {review.deliverables.voiceCount} 条
                                  </span>
                                </li>
                              )}
                              {review.deliverables.artifactTagsCount > 0 && (
                                <li className="cc-yr-ledger-row">
                                  <span className="cc-yr-ledger-key">已归档标签云端作品</span>
                                  <span className="cc-yr-ledger-leader" aria-hidden="true" />
                                  <span className="cc-yr-ledger-val">
                                    {review.deliverables.artifactTagsCount} 件
                                  </span>
                                </li>
                              )}
                            </ul>

                            {!isRedacted
                              && (review.deliverables.projectNames.length > 0
                                || review.deliverables.taskHighlights.length > 0) && (
                              <div className="cc-yr-tag-group" aria-label="本年度代表项目与任务">
                                {review.deliverables.projectNames.map((name) => (
                                  <span key={`proj-${name}`} className="cc-yr-tag">
                                    <FolderKanban size={13} strokeWidth={1.75} aria-hidden="true" />
                                    <span className="cc-yr-tag-text">{name}</span>
                                  </span>
                                ))}
                                {review.deliverables.taskHighlights.map((title) => (
                                  <span key={`task-${title}`} className="cc-yr-tag">
                                    <span className="cc-yr-tag-text">{title}</span>
                                  </span>
                                ))}
                              </div>
                            )}
                          </section>
                        )}

                        {review.chapters.has('memory') && (
                          <section
                            className="cc-yr-section"
                            data-chapter="memory"
                            aria-labelledby="cc-yr-mem-heading"
                            data-yr-reveal="2"
                          >
                            <div className="cc-yr-section-head">
                              <h3 id="cc-yr-mem-heading" className="cc-yr-section-title">
                                长期工作记忆
                              </h3>
                              {review.memory.wikiCount > 0 && (
                                <span className="cc-yr-section-meta">
                                  沉淀 {review.memory.wikiCount} 篇知识记忆
                                </span>
                              )}
                            </div>
                            <ul className="cc-yr-ledger-list">
                              {review.memory.wikiCount > 0 && (
                                <li className="cc-yr-ledger-row">
                                  <span className="cc-yr-ledger-key">已归档长期记忆条目</span>
                                  <span className="cc-yr-ledger-leader" aria-hidden="true" />
                                  <span className="cc-yr-ledger-val">
                                    {review.memory.wikiCount} 篇
                                  </span>
                                </li>
                              )}
                              {review.execution.memoryActions > 0 && (
                                <li className="cc-yr-ledger-row">
                                  <span className="cc-yr-ledger-key">任务中唤醒过往记忆与日记</span>
                                  <span className="cc-yr-ledger-leader" aria-hidden="true" />
                                  <span className="cc-yr-ledger-val">
                                    {review.execution.memoryActions} 次
                                  </span>
                                </li>
                              )}
                            </ul>
                            {!isRedacted && review.memory.wikiTitles.length > 0 && (
                              <div className="cc-yr-tag-group" aria-label="代表记忆条目">
                                {review.memory.wikiTitles.map((title) => (
                                  <span key={`wiki-${title}`} className="cc-yr-tag">
                                    <BookMarked size={13} strokeWidth={1.75} aria-hidden="true" />
                                    <span className="cc-yr-tag-text">{title}</span>
                                  </span>
                                ))}
                              </div>
                            )}
                          </section>
                        )}

                        {review.chapters.has('evolution') && (
                          <section
                            className="cc-yr-section"
                            data-chapter="evolution"
                            aria-labelledby="cc-yr-evo-heading"
                            data-yr-reveal="3"
                          >
                            <div className="cc-yr-section-head">
                              <h3 id="cc-yr-evo-heading" className="cc-yr-section-title">
                                能力进化与团队协同
                              </h3>
                            </div>
                            <ul className="cc-yr-ledger-list">
                              {review.evolution.ownedBotsCount > 0 && (
                                <li className="cc-yr-ledger-row">
                                  <span className="cc-yr-ledger-key">名下管理的专属 AI 员工</span>
                                  <span className="cc-yr-ledger-leader" aria-hidden="true" />
                                  <span className="cc-yr-ledger-val">
                                    {review.evolution.ownedBotsCount} 位
                                  </span>
                                </li>
                              )}
                              {review.evolution.skillEvolutions > 0 && (
                                <li className="cc-yr-ledger-row">
                                  <span className="cc-yr-ledger-key">从真实工作中沉淀/更新技能</span>
                                  <span className="cc-yr-ledger-leader" aria-hidden="true" />
                                  <span className="cc-yr-ledger-val">
                                    {review.evolution.skillEvolutions} 次
                                  </span>
                                </li>
                              )}
                              {review.evolution.skillPublications > 0 && (
                                <li className="cc-yr-ledger-row">
                                  <span className="cc-yr-ledger-key">向 SkillHub 提交共享能力</span>
                                  <span className="cc-yr-ledger-leader" aria-hidden="true" />
                                  <span className="cc-yr-ledger-val">
                                    {review.evolution.skillPublications} 项
                                  </span>
                                </li>
                              )}
                              {review.collaborativeGroups > 0 && (
                                <li className="cc-yr-ledger-row">
                                  <span className="cc-yr-ledger-key">参与多人与多员工协作群组</span>
                                  <span className="cc-yr-ledger-leader" aria-hidden="true" />
                                  <span className="cc-yr-ledger-val">
                                    {review.collaborativeGroups} 个
                                  </span>
                                </li>
                              )}
                            </ul>
                          </section>
                        )}

                        {isRedacted && (
                          <div className="cc-yr-redacted-notice" data-yr-reveal="3">
                            <ShieldCheck size={15} strokeWidth={1.75} aria-hidden="true" />
                            <span>
                              {redactedCount > 0
                                ? `已隐去 ${redactedCount} 项私密项目、任务与记忆标题，背后工作台已完全遮蔽，当前页面可安全截图或分享。`
                                : '背后工作台已完全遮蔽，当前页面可安全截图或分享。'}
                            </span>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                }

                if (actItem.id === 'colophon') {
                  return (
                    <div
                      key="colophon"
                      className={`cc-yr-spread${isSpreadActive ? ' is-active' : ''}`}
                      data-yr-spread="colophon"
                      inert={spreadInert}
                      aria-hidden={!isSpreadActive || undefined}
                    >
                      <section
                        className="cc-yr-section cc-yr-spread-section"
                        aria-labelledby="cc-yr-colophon-heading"
                      >
                        <div className="cc-yr-colophon-grid">
                          <div data-yr-reveal="1">
                            <PosterPreviewCanvas review={review} active={isSpreadActive} />
                          </div>

                          <div className="cc-yr-colophon-copy" data-yr-reveal="2">
                            <h3 id="cc-yr-colophon-heading" className="cc-yr-section-title">
                              分享长图预览与摘要
                            </h3>
                            <p className="cc-yr-colophon-desc">
                              左侧分享长图已随当前界面主题生成 2× 高清版式，默认剥离全部私密项目名、任务标题与知识条目名称，可直接对外分享。
                            </p>

                            <ul className="cc-yr-ledger-list cc-yr-colophon-meta">
                              <li className="cc-yr-ledger-row">
                                <span className="cc-yr-ledger-key">统计年度</span>
                                <span className="cc-yr-ledger-leader" aria-hidden="true" />
                                <span className="cc-yr-ledger-val">{review.year}</span>
                              </li>
                              <li className="cc-yr-ledger-row">
                                <span className="cc-yr-ledger-key">年度协作角色</span>
                                <span className="cc-yr-ledger-leader" aria-hidden="true" />
                                <span className="cc-yr-ledger-val">{review.archetype.title}</span>
                              </li>
                              <li className="cc-yr-ledger-row">
                                <span className="cc-yr-ledger-key">主力协作搭档</span>
                                <span className="cc-yr-ledger-leader" aria-hidden="true" />
                                <span className="cc-yr-ledger-val">
                                  {review.topPartner?.displayName || 'AI 员工'}
                                </span>
                              </li>
                              <li className="cc-yr-ledger-row">
                                <span className="cc-yr-ledger-key">分享隐私保护</span>
                                <span className="cc-yr-ledger-leader" aria-hidden="true" />
                                <span className="cc-yr-ledger-val">
                                  {redactedCount > 0 ? `已隔离 ${redactedCount} 项私密标题` : '零私密标题外露'}
                                </span>
                              </li>
                            </ul>

                            <div className="cc-yr-colophon-stamp-note">
                              <span className="cc-yr-archetype-crest" aria-hidden="true">
                                <span>{sealChars[0]} · {sealChars[1]}</span>
                              </span>
                              <span>
                                点击下方「保存分享长图」即可导出 1440×2000 PNG 高清图片，或复制纯文本分享摘要。
                              </span>
                            </div>
                          </div>
                        </div>
                      </section>
                    </div>
                  );
                }

                return null;
              })}
            </div>
          )}
        </div>

        {!loading && !error && review && (
          <footer className="cc-yr-footer">
            {acts.length > 1 && (
              <div className="cc-yr-turner" role="group" aria-label="画册翻页">
                <button
                  type="button"
                  className="cc-yr-turn-btn"
                  data-action="prev-year-review-act"
                  disabled={safeActIndex === 0}
                  aria-label="上一章"
                  onClick={() => setActiveActIndex((idx) => Math.max(0, idx - 1))}
                >
                  <ChevronLeft size={16} strokeWidth={1.75} aria-hidden="true" />
                  <span>上一页</span>
                </button>
                <span className="cc-yr-turn-count" aria-live="polite">
                  {safeActIndex + 1} / {acts.length}
                </span>
                <button
                  type="button"
                  className="cc-yr-turn-btn"
                  data-action="next-year-review-act"
                  disabled={safeActIndex >= acts.length - 1}
                  aria-label="下一章"
                  onClick={() => setActiveActIndex((idx) => Math.min(acts.length - 1, idx + 1))}
                >
                  <span>下一页</span>
                  <ChevronRight size={16} strokeWidth={1.75} aria-hidden="true" />
                </button>
              </div>
            )}

            <div className="cc-yr-footer-status" role="status" aria-live="polite">
              {feedback && (
                <span className="cc-yr-feedback-pill">
                  <Check size={14} strokeWidth={2} aria-hidden="true" />
                  <span>{feedback}</span>
                </span>
              )}
            </div>

            <div className="cc-yr-footer-actions">
              {review.mode === 'starter' ? (
                <button
                  type="button"
                  className="cc-yr-btn-primary"
                  data-action="start-first-task"
                  onClick={handleStartFirstTask}
                >
                  <span>交代第一个任务</span>
                  <ArrowRight size={15} strokeWidth={1.75} aria-hidden="true" />
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="cc-yr-btn-secondary"
                    data-action="copy-share-summary"
                    onClick={handleCopySummary}
                  >
                    <Copy size={15} strokeWidth={1.75} aria-hidden="true" />
                    <span>复制分享摘要</span>
                  </button>
                  <button
                    type="button"
                    className="cc-yr-btn-primary"
                    data-action="export-share-poster"
                    disabled={exporting}
                    onClick={handleExportPoster}
                  >
                    <Download size={15} strokeWidth={1.75} aria-hidden="true" />
                    <span>{exporting ? '正在生成长图…' : '保存分享长图'}</span>
                  </button>
                </>
              )}
            </div>
          </footer>
        )}
      </div>
    </div>
  );
}
