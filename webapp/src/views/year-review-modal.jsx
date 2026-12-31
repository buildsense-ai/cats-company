import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Compass,
  Copy,
  Download,
  Eye,
  EyeOff,
  MailOpen,
  RectangleHorizontal,
  RectangleVertical,
  RotateCcw,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { api } from '../api';
import useDialogBehavior from '../utils/use-dialog-behavior';
import { createLetterSoundEngine } from '../utils/year-review-sound';
import {
  DEFAULT_YEAR_REVIEW_YEAR,
  archetypeSealChars,
  buildActivityHeatmapMatrix,
  buildExecutionBreakdown,
  buildGuillocheStrands,
  buildMonthAggregateSeal,
  buildMonthContourSeal,
  buildRidgeStrands,
  buildSankeyRibbons,
  buildShareSummaryText,
  buildYearReviewActs,
  buildYearReviewAtlasModel,
  countRedactedTitles,
  dayIndexToDateLabel,
  drawYearReviewAtlasOnCanvas,
  drawYearReviewPosterOnCanvas,
  formatChineseDate,
  monthDaysInYear,
  monthOffsetInYear,
  normalizeYearReview,
  renderYearReviewAtlasBlob,
  renderYearReviewPosterBlob,
} from '../utils/year-review';
import '../css/year-review.css';

const INK = 'var(--yr-paper-ink)';
const INK_MUTED = 'var(--yr-paper-muted)';
const PAPER_BLUE = 'var(--yr-ink-primary)';
const CINNABAR = 'var(--yr-ink-peak)';
const SPRUCE = 'var(--yr-ink-secondary-plate)';
const TICK_MUTED = 'var(--yr-tick-muted)';
const RIBBON_INKS = [
  'var(--yr-ribbon-1)',
  'var(--yr-ribbon-2)',
  'var(--yr-ribbon-3)',
  'var(--yr-ribbon-4)',
  'var(--yr-ribbon-5)',
  'var(--yr-ribbon-6)',
];
const HEAT_COLORS = [
  'var(--yr-heat-0)',
  'var(--yr-heat-1)',
  'var(--yr-heat-2)',
  'var(--yr-heat-3)',
  'var(--yr-heat-4)',
  'var(--yr-heat-5)',
];
const SPECTRUM_INKS = [
  'var(--yr-spec-1)',
  'var(--yr-spec-2)',
  'var(--yr-spec-3)',
  'var(--yr-spec-4)',
  'var(--yr-spec-5)',
];

function interpolateSpectrumInk(t) {
  const clamped = Math.max(0, Math.min(1, t));
  const scaled = clamped * (SPECTRUM_INKS.length - 1);
  const lo = Math.min(SPECTRUM_INKS.length - 2, Math.floor(scaled));
  const pct = Math.round((scaled - lo) * 100);
  if (pct <= 0) return SPECTRUM_INKS[lo];
  if (pct >= 100) return SPECTRUM_INKS[lo + 1];
  return `color-mix(in srgb, ${SPECTRUM_INKS[lo + 1]} ${pct}%, ${SPECTRUM_INKS[lo]})`;
}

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

function formatTopologySummary(execution, connectedChannels) {
  const parts = [];
  if (execution.authorizedDevices >= 2) {
    parts.push(`当前有效授权 ${execution.authorizedDevices} 台电脑`);
  } else if (execution.authorizedDevices === 1) {
    parts.push('当前有效授权 1 台电脑');
  } else {
    parts.push('当前无有效授权环境');
  }
  if (execution.remoteTargetCalls > 0) {
    parts.push(`跨端调度 ${execution.remoteTargetCalls} 次`);
  }
  if (connectedChannels.length > 0) {
    parts.push(`已连通 ${connectedChannels.join('、')}`);
  }
  return parts.join(' · ');
}

function OdometerReel({ value, grouped = true, active = true, className = '' }) {
  const numeric = Math.trunc(Number(value) || 0);
  const formatted = grouped ? numeric.toLocaleString('en-US') : String(numeric);
  const chars = Array.from(formatted);
  let wheelOrder = 0;

  return (
    <span className={`cc-yr-reel ${active ? 'is-rolling' : ''} ${className}`.trim()} aria-label={formatted}>
      {chars.map((ch, idx) => {
        if (!/\d/.test(ch)) {
          return (
            <span key={`sep-${idx}`} className="cc-yr-reel-sep" aria-hidden="true">
              {ch}
            </span>
          );
        }
        const target = Number(ch);
        const steps = 2 + (wheelOrder % 3);
        const delayMs = wheelOrder * 45;
        wheelOrder += 1;
        const stack = Array.from({ length: steps + 1 }, (_, k) => (target + 10 - (steps - k)) % 10);
        return (
          <span key={`d-${idx}-${ch}`} className="cc-yr-reel-slot" aria-hidden="true">
            <span
              className="cc-yr-reel-track"
              style={{
                '--reel-steps': steps,
                '--reel-delay': `${delayMs}ms`,
              }}
            >
              {stack.map((digit, sIdx) => (
                <span key={sIdx} className="cc-yr-reel-digit">{digit}</span>
              ))}
            </span>
          </span>
        );
      })}
    </span>
  );
}

function CatsCoFolioMark({ className = '', size = 28, unfold = false }) {
  return (
    <svg
      viewBox="0 0 64 44"
      width={size}
      height={Math.round((size * 44) / 64)}
      className={`cc-yr-folio-mark ${unfold ? 'is-unfolding' : ''} ${className}`.trim()}
      aria-hidden="true"
    >
      <path d="M32 31 L8 21 L12 13 L32 27 Z" className="is-ray is-ray-l2" />
      <path d="M32 31 L17 7 L24 4 L32 27 Z" className="is-ray is-ray-l1" />
      <path d="M32 31 L40 4 L47 7 L32 27 Z" className="is-ray is-ray-r1" />
      <path d="M32 31 L52 13 L56 21 L32 27 Z" className="is-ray is-ray-r2" />
      <path
        d="M4 36 L27 30.5 C30.3 29.7 33.7 29.7 37 30.5 L60 36 L58 41 L35.5 35.4 C33.2 34.8 30.8 34.8 28.5 35.4 L6 41 Z"
        className="is-spine"
      />
    </svg>
  );
}

function PosterPreviewCanvas({ review }) {
  const canvasRef = useRef(null);
  const [themeRevision, setThemeRevision] = useState(0);

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver !== 'function') {
      return undefined;
    }
    const rootEl = document.documentElement;
    if (!rootEl) return undefined;
    const observer = new MutationObserver(() => {
      setThemeRevision((n) => n + 1);
    });
    observer.observe(rootEl, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-liquid-variant', 'data-tide'],
    });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!canvasRef.current || !review) return;
    drawYearReviewPosterOnCanvas(canvasRef.current, review, { scale: 2 });
  }, [review, themeRevision]);

  return (
    <canvas
      ref={canvasRef}
      className="cc-yr-poster-canvas"
      aria-label={`${review.year} 年度脱敏海报预览`}
    />
  );
}

function CoverEnvelopeSheet({
  review,
  active,
  onOpenLetter,
  onStartTask,
}) {
  const partnerName = review.topPartner?.displayName || 'AI 员工';
  const sealChars = archetypeSealChars(review.archetype.id);
  const isStarter = review.mode !== 'full';

  return (
    <div className="cc-yr-envelope-wrap">
      <div className={`cc-yr-envelope-card ${active ? 'is-unsealed' : ''}`}>
        <svg viewBox="0 0 520 710" className="cc-yr-envelope-svg" aria-hidden="true">
          <defs>
            <linearGradient id="yr-env-body" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" style={{ stopColor: 'var(--yr-env-body-1)' }} />
              <stop offset="55%" style={{ stopColor: 'var(--yr-env-body-2)' }} />
              <stop offset="100%" style={{ stopColor: 'var(--yr-env-body-3)' }} />
            </linearGradient>
            <linearGradient id="yr-env-pocket" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" style={{ stopColor: 'var(--yr-env-pocket-1)' }} />
              <stop offset="100%" style={{ stopColor: 'var(--yr-env-pocket-2)' }} />
            </linearGradient>
            <linearGradient id="yr-env-letter" x1="0" y1="0" x2="0.8" y2="1">
              <stop offset="0%" style={{ stopColor: 'var(--yr-env-letter-1)' }} />
              <stop offset="100%" style={{ stopColor: 'var(--yr-env-letter-2)' }} />
            </linearGradient>
            <clipPath id="yr-env-slot">
              <path d="M52 16 H468 V364 L280 512 H240 L52 364 Z" />
            </clipPath>
          </defs>

          {/* Back envelope board */}
          <rect x="52" y="288" width="416" height="388" rx="10" fill="url(#yr-env-body)" stroke="var(--yr-env-stroke)" strokeWidth="1" />

          {/* Open top flap behind extracted letter (unfolds upward on unseal) */}
          <path
            d="M52 292 L246 34 Q260 20 274 34 L468 292 Z"
            className="cc-yr-env-topflap"
            fill="var(--yr-env-flap)"
            stroke="var(--yr-env-stroke)"
            strokeWidth="1"
          />

          {/* Extracted inner letter sheet */}
          <g clipPath="url(#yr-env-slot)">
            <g className="cc-yr-env-slip">
              <rect x="76" y="46" width="368" height="456" rx="4" fill="url(#yr-env-letter)" stroke="var(--yr-env-letter-stroke)" strokeWidth="0.9" />
              <circle
                cx="402"
                cy="84"
                r="16"
                fill="none"
                stroke={PAPER_BLUE}
                strokeWidth="0.8"
                strokeDasharray="2 2.5"
                opacity="0.65"
                className="cc-yr-env-postmark"
              />
              <circle
                cx="402"
                cy="84"
                r="10.8"
                pathLength="1"
                fill="none"
                stroke={PAPER_BLUE}
                strokeWidth="0.8"
                opacity="0.55"
                className="cc-yr-env-postmark-ring"
              />
            </g>
          </g>

          {/* Front envelope pocket folds */}
          <path d="M52 292 L260 466 L52 668 Z" fill="var(--yr-env-fold-left)" stroke="var(--yr-env-stroke)" strokeWidth="0.8" />
          <path d="M468 292 L260 466 L468 668 Z" fill="var(--yr-env-fold-right)" stroke="var(--yr-env-stroke)" strokeWidth="0.8" />
          <path
            d="M52 668 L244 458 Q260 444 276 458 L468 668 Q468 676 458 676 H62 Q52 676 52 668 Z"
            fill="url(#yr-env-pocket)"
            stroke="var(--yr-env-stroke)"
            strokeWidth="1"
          />

          {/* Closed front flap before unsealing (folds open at hinge y=292) */}
          <path
            d="M52 292 L246 450 Q260 463 274 450 L468 292 Z"
            className="cc-yr-env-sealed-flap"
            fill="var(--yr-env-flap)"
            stroke="var(--yr-env-stroke)"
            strokeWidth="1"
          />

          {/* Wax seal impression on envelope */}
          <g transform="translate(260 456)">
            <g className="cc-yr-env-wax">
              <circle r="22" fill="var(--yr-wax-fill)" />
              <circle r="18" fill="none" stroke="var(--yr-wax-ring)" strokeWidth="0.8" strokeOpacity="0.7" />
              <path d="M-8 5 L-6 -7 L-1 -2 L0 -2 L1 -2 L6 -7 L8 5 Z" fill="var(--yr-wax-emblem)" />
            </g>
          </g>
        </svg>

        {/* Crisp accessible HTML typography rising out of the envelope pocket in lockstep with the letter slip */}
        <div className="cc-yr-env-letter-window">
          <div className="cc-yr-env-letter-rise">
            <div className="cc-yr-env-letter-text">
              <p className="cc-yr-cue-line is-salutation" style={{ '--cue-delay': '760ms' }}>
                展信佳，{review.displayName}。
              </p>
              {isStarter ? (
                <>
                  <p className="cc-yr-cue-line" style={{ '--cue-delay': '940ms' }}>
                    这是与 {partnerName} 相识的第 {review.companionDays} 天。
                  </p>
                  <p className="cc-yr-cue-line" style={{ '--cue-delay': '1120ms' }}>
                    {review.partnerNote || review.archetype.summary}
                  </p>
                </>
              ) : (
                <>
                  <p className="cc-yr-cue-line" style={{ '--cue-delay': '930ms' }}>
                    还记得年初刚坐到工作台前吗？
                  </p>
                  <p className="cc-yr-cue-line" style={{ '--cue-delay': '1100ms' }}>
                    那时还不知道，你与 {partnerName}
                  </p>
                  <p className="cc-yr-cue-line" style={{ '--cue-delay': '1270ms' }}>
                    会在这一年里写下怎样的故事……
                  </p>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="cc-yr-env-imprint">
          <div className="cc-yr-env-year-row">
            <span className="cc-yr-env-brand">
              <CatsCoFolioMark size={22} unfold />
              <span>CatsCo Annual Letter</span>
            </span>
            <OdometerReel value={review.year} grouped={false} active={active} className="cc-yr-env-year" />
          </div>
          <div className="cc-yr-env-archetype-row">
            <span className="cc-yr-env-archetype">{review.archetype.title}</span>
            <span className="cc-yr-env-seal-tag">{sealChars.join(' · ')}</span>
          </div>
        </div>
      </div>

      <div className="cc-yr-cover-cta">
        {isStarter ? (
          onStartTask && (
            <button
              type="button"
              className="cc-yr-open-letter-btn"
              data-action="start-first-task"
              onClick={onStartTask}
            >
              <span>开启第一项协作任务</span>
              <ArrowRight size={15} strokeWidth={1.8} aria-hidden="true" />
            </button>
          )
        ) : (
          <button
            type="button"
            className="cc-yr-open-letter-btn"
            data-action="open-letter-cta"
            onClick={onOpenLetter}
          >
            <MailOpen size={15} strokeWidth={1.8} aria-hidden="true" />
            <span>拆信展读</span>
          </button>
        )}
      </div>
    </div>
  );
}

function DaysStationerySheet({ review, active }) {
  const totalTurns = review.userMessages + review.partnerReplies;
  const activeMonths = review.monthlyActiveDays.filter((d) => d > 0).length;
  const partnerName = review.topPartner?.displayName || 'AI 员工';

  return (
    <figure className="cc-yr-sheet cc-yr-sheet--stationery">
      <div className="cc-yr-backing-leaf" aria-hidden="true" />
      <div className="cc-yr-paper-leaf">
        <header className="cc-yr-leaf-mark">
          <CatsCoFolioMark size={26} />
        </header>

        <div className="cc-yr-days-hero">
          <OdometerReel value={totalTurns} active={active} className="cc-yr-days-number" />
          <p className="cc-yr-days-unit">个并肩推进的工作回合</p>
        </div>

        <div className="cc-yr-days-prose">
          {review.firstActiveDate && (
            <p className="cc-yr-cue-line" style={{ '--cue-delay': '420ms' }}>
              {review.year} 年的第一次协作，始于 <strong className="cc-yr-date-ink">{review.firstActiveDate}</strong>。
            </p>
          )}
          {review.lastActiveDate && review.lastActiveDate !== review.firstActiveDate && (
            <p className="cc-yr-cue-line" style={{ '--cue-delay': '610ms' }}>
              最近一次落笔，留在 <strong className="cc-yr-date-ink">{review.lastActiveDate}</strong>。
            </p>
          )}
          <p className="cc-yr-cue-line is-note" style={{ '--cue-delay': '800ms' }}>
            {review.partnerNote || `这一年你与 ${partnerName} 在工作台默契往返，把想法一步步推向交付。`}
          </p>
        </div>

        <dl className="cc-yr-days-ledger">
          <div className="cc-yr-days-row" style={{ '--cue-delay': '980ms' }}>
            <dt>独立推进任务</dt>
            <dd>{review.privateTasksCount.toLocaleString('en-US')}</dd>
          </div>
          <div className="cc-yr-days-row" style={{ '--cue-delay': '1130ms' }}>
            <dt>相伴活跃月份</dt>
            <dd>{activeMonths}</dd>
          </div>
          <div className="cc-yr-days-row" style={{ '--cue-delay': '1280ms' }}>
            <dt>并肩活跃天数（相识 {review.companionDays} 天）</dt>
            <dd>{review.activeDays.toLocaleString('en-US')}</dd>
          </div>
        </dl>
      </div>
    </figure>
  );
}

function DailyRingSheet({ review }) {
  const strands = useMemo(() => buildGuillocheStrands(84, 260, 214), []);
  const orbitStrands = useMemo(
    () => [0, 21, 42, 63].map((idx) => strands[idx]).filter(Boolean),
    [strands],
  );
  const totalDays = review.dailyTurns.length;
  const maxDayTurns = Math.max(1, ...review.dailyTurns);
  const tau = Math.PI * 2;

  const ticks = useMemo(() => review.dailyTurns.map((n, idx) => {
    const angle = (idx * tau) / totalDays;
    const outer = n > 0 ? 290 + Math.min(19, Math.log2(n + 1) * 4.4) : 284;
    const inner = 278;
    return {
      key: idx,
      active: n > 0,
      isPeak: n > 0 && n === maxDayTurns,
      delayMs: 360 + Math.round((1920 * idx) / Math.max(1, totalDays)),
      x1: Number((Math.sin(angle) * inner).toFixed(2)),
      y1: Number((-Math.cos(angle) * inner).toFixed(2)),
      x2: Number((Math.sin(angle) * outer).toFixed(2)),
      y2: Number((-Math.cos(angle) * outer).toFixed(2)),
    };
  }), [maxDayTurns, review.dailyTurns, tau, totalDays]);

  return (
    <figure className="cc-yr-sheet cc-yr-sheet--plate">
      <div className="cc-yr-paper-plate">
        <div className="cc-yr-ring-visual">
          <svg viewBox="-325 -325 650 650" className="cc-yr-ring-svg" aria-hidden="true">
            <defs>
              <linearGradient id="yr-ring-spectrum" x1="0.08" y1="0.74" x2="0.94" y2="0.18">
                <stop offset="0%" style={{ stopColor: 'var(--yr-spec-1)' }} />
                <stop offset="26%" style={{ stopColor: 'var(--yr-spec-2)' }} />
                <stop offset="52%" style={{ stopColor: 'var(--yr-spec-3)' }} />
                <stop offset="76%" style={{ stopColor: 'var(--yr-spec-4)' }} />
                <stop offset="100%" style={{ stopColor: 'var(--yr-spec-5)' }} />
              </linearGradient>
            </defs>
            <g className="cc-yr-turn-etching" fill="none" stroke="url(#yr-ring-spectrum)">
              <g className="cc-yr-ring-drift">
                {strands.map((s, idx) => (
                  <path
                    key={s.key}
                    d={s.d}
                    className="cc-yr-ring-strand"
                    style={{ '--strand-delay': `${180 + idx * 11}ms` }}
                    strokeWidth={s.major ? 0.98 : 0.54}
                    opacity={s.opacity}
                  />
                ))}
                {orbitStrands.map((s, oIdx) => (
                  <path
                    key={`orbit-${s.key}`}
                    d={s.d}
                    pathLength="1"
                    className="cc-yr-orbit-stroke"
                    style={{ '--orbit-delay': `${640 + oIdx * 840}ms` }}
                    stroke={oIdx % 2 === 0 ? CINNABAR : PAPER_BLUE}
                    strokeWidth="1.45"
                  />
                ))}
                <circle r="154" strokeWidth="0.55" opacity="0.45" />
                <circle r="273" strokeWidth="0.55" opacity="0.45" />
              </g>
            </g>
            <g className="cc-yr-ring-ticks">
              {ticks.map((t) => (
                <g key={t.key}>
                  <line
                    x1={t.x1}
                    y1={t.y1}
                    x2={t.x2}
                    y2={t.y2}
                    pathLength={t.active ? '1' : undefined}
                    className={`cc-yr-ring-tick ${t.active ? 'is-active' : ''} ${t.isPeak ? 'is-peak' : ''}`}
                    style={{ '--tick-delay': `${t.delayMs}ms` }}
                    stroke={t.isPeak ? CINNABAR : (t.active ? INK : TICK_MUTED)}
                    strokeWidth={t.active ? 1.85 : 0.9}
                    strokeLinecap="round"
                  />
                  {t.isPeak && (
                    <circle
                      cx={t.x2}
                      cy={t.y2}
                      r="3.2"
                      fill={CINNABAR}
                      className="cc-yr-ink-point"
                      style={{ '--point-delay': `${t.delayMs + 220}ms` }}
                    />
                  )}
                </g>
              ))}
            </g>
          </svg>
          <div className="cc-yr-ring-center">
            <strong className="cc-yr-ring-count cc-yr-cue-line" style={{ '--cue-delay': '380ms' }}>
              {review.activeDays}
            </strong>
            <span className="cc-yr-ring-unit cc-yr-cue-line" style={{ '--cue-delay': '520ms' }}>
              全年并肩天数
            </span>
          </div>
        </div>

        <div className="cc-yr-ring-footer">
          <h3 className="cc-yr-serif-headline cc-yr-cue-line" style={{ '--cue-delay': '760ms' }}>
            {review.longestStreakDays > 1
              ? `最长连续 ${review.longestStreakDays} 天，未曾中断。`
              : '每一个并肩推进的日子，都留下了刻度。'}
          </h3>
          {(review.streakStartDate && review.streakEndDate) && (
            <p className="cc-yr-ring-meta cc-yr-cue-line" style={{ '--cue-delay': '960ms' }}>
              从 {review.streakStartDate} 到 {review.streakEndDate}
              {review.peakWindow ? ` · 常在${review.peakWindow}` : ''}
              {review.lateNightDays > 0 ? ` · ${review.lateNightDays} 个深夜仍在守候` : ''}
            </p>
          )}
          <p className="cc-yr-plate-caption cc-yr-cue-line" style={{ '--cue-delay': '1140ms' }}>
            外圈 {totalDays} 条刻度，一天一条。深色刻度代表当天与 AI 员工真实推进过工作。
          </p>
        </div>
      </div>
    </figure>
  );
}

function MonthlyAlmanacTrifold({
  review,
  selectedMonth,
  onSelectMonth,
}) {
  const globalMaxDay = review.hasDailyTurns ? Math.max(1, ...review.dailyTurns) : 1;
  const maxMonthTurns = Math.max(1, ...review.monthlyTurns);
  const peakMonth = review.busiestMonth || 1;
  const totalYearTurns = Math.max(1, review.monthlyTurns.reduce((a, b) => a + b, 0));

  const monthSeals = useMemo(() => Array.from({ length: 12 }, (_, mIdx) => {
    const days = review.monthlyActiveDays[mIdx] || 0;
    const turns = review.monthlyTurns[mIdx] || 0;
    if (!review.hasDailyTurns) {
      return {
        month: mIdx + 1,
        days,
        turns,
        seal: buildMonthAggregateSeal(turns || days, maxMonthTurns),
        dayValues: [],
      };
    }
    const offset = monthOffsetInYear(review.year, mIdx);
    const len = monthDaysInYear(review.year, mIdx);
    const slice = review.dailyTurns.slice(offset, offset + len);
    return {
      month: mIdx + 1,
      days,
      turns,
      seal: buildMonthContourSeal(slice, globalMaxDay),
      dayValues: slice,
    };
  }), [globalMaxDay, maxMonthTurns, review.dailyTurns, review.hasDailyTurns, review.monthlyActiveDays, review.monthlyTurns, review.year]);

  const current = monthSeals[Math.max(0, Math.min(11, selectedMonth - 1))];
  const sharePct = current.turns > 0
    ? Math.max(1, Math.round((current.turns * 100) / totalYearTurns))
    : 0;
  const firstWeekday = (new Date(Date.UTC(review.year, current.month - 1, 1)).getUTCDay() + 6) % 7;
  const monthDayMax = current.dayValues.length > 0 ? Math.max(1, ...current.dayValues) : 1;

  return (
    <figure className="cc-yr-sheet cc-yr-sheet--trifold" data-chapter="rhythm">
      <div className="cc-yr-trifold-paper">
        <div className="cc-yr-trifold-creases" aria-hidden="true">
          <span className="is-fold-1" />
          <span className="is-fold-2" />
        </div>

        <div className="cc-yr-almanac-layout">
          {/* Left Panel: Selected Month Readout + Pinned 31-Day Calendar Slip (only when daily evidence exists) */}
          <div className="cc-yr-almanac-left">
            <div className="cc-yr-almanac-Summary">
              <h3 className="cc-yr-almanac-month">{current.month} 月</h3>
              <p className="cc-yr-almanac-lead">
                {current.month === peakMonth && current.turns > 0 ? '最充实的一个月' : '逐月协作回望'}
                {current.month === peakMonth && current.days > 0 && (
                  <em className="cc-yr-peak-pill">全年峰值</em>
                )}
              </p>
              <p className="cc-yr-month-readout" aria-live="polite">
                <strong className="cc-yr-sr-only">{current.month} 月</strong>
                <span>
                  活跃 {current.days} 天 · 共 {current.turns} 回合
                  {current.turns > 0 ? `（占全年 ${sharePct}%）` : ' · 当月留白'}
                </span>
              </p>
            </div>

            {review.hasDailyTurns ? (
              <div key={`cal-${current.month}`} className="cc-yr-pinned-calendar" aria-hidden="true">
                <span className="cc-yr-paper-sticker" />
                <div className="cc-yr-cal-weekdays">
                  {['一', '二', '三', '四', '五', '六', '日'].map((w) => (
                    <span key={w}>{w}</span>
                  ))}
                </div>
                <div className="cc-yr-cal-grid">
                  {Array.from({ length: firstWeekday }, (_, k) => (
                    <span key={`pad-${k}`} className="cc-yr-cal-cell is-empty" />
                  ))}
                  {current.dayValues.map((val, idx) => {
                    const isDayPeak = val > 0 && val === monthDayMax;
                    const ratio = val > 0 ? 0.54 + 0.46 * Math.sqrt(val / monthDayMax) : 0;
                    return (
                      <span
                        key={idx + 1}
                        className={`cc-yr-cal-cell ${val > 0 ? 'is-active' : ''} ${isDayPeak ? 'is-peak' : ''}`}
                        style={val > 0
                          ? { '--dot-scale': ratio.toFixed(2), '--dot-delay': `${140 + idx * 12}ms` }
                          : undefined}
                      >
                        <span className="cc-yr-cal-dot" />
                        <span className="cc-yr-cal-num">{idx + 1}</span>
                      </span>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div key={`agg-${current.month}`} className="cc-yr-pinned-calendar" aria-hidden="true">
                <span className="cc-yr-paper-sticker" />
                <p className="cc-yr-almanac-agg-head">已知年度节律摘要</p>
                <p className="cc-yr-plate-caption">
                  全年并肩活跃 {review.activeDays} 天
                  {review.longestStreakDays > 1 ? ` · 最长连续 ${review.longestStreakDays} 天` : ''}
                  {review.peakWindow ? ` · 常在${review.peakWindow}` : ''}
                </p>
              </div>
            )}
          </div>

          {/* Right Two Panels: 12 Monthly Contour Engraving Seals */}
          <div className="cc-yr-almanac-right">
            <div className="cc-yr-month-chart" role="group" aria-label="全年十二个月协作等高线印章">
              {monthSeals.map((item, mIdx) => {
                const isSelected = item.month === current.month;
                const isPeak = item.turns > 0 && item.month === peakMonth;
                const inkColor = isPeak ? CINNABAR : PAPER_BLUE;
                return (
                  <button
                    key={item.month}
                    type="button"
                    data-month={item.month}
                    className={`cc-yr-month-col ${isSelected ? 'is-selected' : ''} ${isPeak ? 'is-peak' : ''}`}
                    style={{ '--seal-delay': `${240 + mIdx * 64}ms` }}
                    aria-pressed={isSelected ? 'true' : 'false'}
                    aria-label={`${item.month} 月：活跃 ${item.days} 天，共 ${item.turns} 回合`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectMonth(item.month);
                    }}
                  >
                    <svg viewBox="-72 -72 144 144" className="cc-yr-seal-svg" aria-hidden="true">
                      {isSelected && (
                        <circle
                          r="68"
                          pathLength="1"
                          fill="none"
                          stroke={INK}
                          strokeWidth="1.25"
                          strokeOpacity="0.72"
                          className="cc-yr-seal-select-ring"
                        />
                      )}
                      <g
                        className={`cc-yr-month-seal-ink ${(isSelected || isPeak) ? 'is-live' : ''}`}
                        fill="none"
                        stroke={inkColor}
                      >
                        {item.seal.rings.map((d, rIdx) => (
                          <path key={rIdx} d={d} strokeWidth="0.52" opacity="0.56" />
                        ))}
                        {(isSelected || isPeak) && item.seal.rings[0] && (
                          <path
                            d={item.seal.rings[0]}
                            pathLength="1"
                            className="cc-yr-orbit-stroke"
                            style={{ '--orbit-delay': `${360 + mIdx * 90}ms` }}
                            stroke={isPeak ? CINNABAR : inkColor}
                            strokeWidth="1.15"
                          />
                        )}
                        {item.seal.ticks.map((tk) => (
                          <line
                            key={tk.day}
                            x1={tk.x1}
                            y1={tk.y1}
                            x2={tk.x2}
                            y2={tk.y2}
                            strokeWidth="1.25"
                            opacity={tk.value > 0 ? 0.76 : 0.22}
                          />
                        ))}
                      </g>
                      {item.seal.ticks.filter((tk) => tk.value > 0).map((tk) => (
                        <circle
                          key={`dot-${tk.day}`}
                          cx={tk.x2}
                          cy={tk.y2}
                          r={tk.isPeak ? 2.4 : 1.65}
                          fill={tk.isPeak ? CINNABAR : inkColor}
                        />
                      ))}
                      <text
                        x="0"
                        y="5"
                        textAnchor="middle"
                        className="cc-yr-seal-num"
                        fill={inkColor}
                      >
                        {String(item.month).padStart(2, '0')}
                      </text>
                    </svg>
                    <span className="cc-yr-month-label">{item.month}月</span>
                    <span className="cc-yr-month-turns">{item.turns.toLocaleString('en-US')}</span>
                  </button>
                );
              })}
            </div>
            <p className="cc-yr-trifold-hint">
              {review.hasDailyTurns
                ? '外圈一格一天，刻度越长代表当日协作越深 · 点击任意月份切换左侧日历'
                : '按各月已知活跃天数与协作回合绘制 · 点击任意月份查看当月汇总'}
            </p>
          </div>
        </div>

        {/* Screen-reader full 12-month data table */}
        <table className="cc-yr-month-table cc-yr-sr-only">
          <caption>{review.year} 年 1 至 12 月活跃天数与工作回合明细</caption>
          <thead>
            <tr>
              <th scope="col">月份</th>
              <th scope="col">活跃天数</th>
              <th scope="col">工作回合</th>
            </tr>
          </thead>
          <tbody>
            {monthSeals.map((item) => (
              <tr key={item.month}>
                <th scope="row">{item.month} 月</th>
                <td>{item.days} 天</td>
                <td>{item.turns} 回合</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
}

function ExecutionRibbonsTrifold({
  review,
  selectedLane,
  onSelectLane,
  active = true,
}) {
  const lanes = useMemo(() => {
    if (review.toolSeries.length > 0) return review.toolSeries.slice(0, 6);
    if (review.partnerSeries.length > 0) return review.partnerSeries.slice(0, 6);
    return [];
  }, [review.partnerSeries, review.toolSeries]);

  const safeIndex = Math.max(0, Math.min(Math.max(0, lanes.length - 1), selectedLane));
  const currentLane = lanes[safeIndex] || null;
  const totalCount = Math.max(1, lanes.reduce((acc, item) => acc + item.count, 0));
  const monthlyMax = Math.max(1, ...lanes.flatMap((item) => (item.monthly && item.monthly.length === 12 ? item.monthly : [0])));
  const sankeyHeight = Math.max(220, lanes.length * 58);
  const ribbons = useMemo(
    () => buildSankeyRibbons(
      lanes,
      320,
      sankeyHeight / 2,
      0,
      sankeyHeight,
      Math.min(172, sankeyHeight * 0.56),
      { slotAligned: true },
    ),
    [lanes, sankeyHeight],
  );
  const currentHasMonthly = Boolean(currentLane && Array.isArray(currentLane.monthly) && currentLane.monthly.length === 12);
  const currentRidge = useMemo(
    () => (currentHasMonthly ? buildRidgeStrands(currentLane.monthly, 54, 24, 5) : null),
    [currentHasMonthly, currentLane],
  );
  const topologyLine = formatTopologySummary(review.execution, review.connectedChannels);

  return (
    <figure className="cc-yr-sheet cc-yr-sheet--trifold" data-chapter="execution">
      <div className="cc-yr-trifold-paper">
        <div className="cc-yr-trifold-creases" aria-hidden="true">
          <span className="is-fold-1" />
          <span className="is-fold-2" />
        </div>

        <div className="cc-yr-exec-layout">
          <div className="cc-yr-exec-left">
            <div className="cc-yr-exec-summary">
              {review.execution.totalToolCalls > 0 ? (
                <>
                  <div className="cc-yr-exec-hero">
                    <OdometerReel
                      value={review.execution.totalToolCalls}
                      active={active}
                      className="cc-yr-exec-count"
                    />
                    <span className="cc-yr-exec-unit">次操作</span>
                  </div>
                  <h3 className="cc-yr-exec-subline">
                    AI 员工团队全年为你动手执行
                  </h3>
                </>
              ) : (
                <h3 className="cc-yr-serif-headline">
                  已连通多端渠道，AI 员工随时待命响应
                </h3>
              )}
              <p className="cc-yr-exec-topology">{topologyLine}</p>
            </div>

            {currentLane && (
              <div className="cc-yr-exec-selected-card" aria-live="polite">
                <div className="cc-yr-exec-selected-head">
                  <strong style={{ color: RIBBON_INKS[safeIndex % RIBBON_INKS.length] }}>
                    {currentLane.label}
                  </strong>
                  <span>
                    {currentLane.count.toLocaleString('en-US')} 次
                    {currentHasMonthly ? ` · 覆盖 ${currentLane.months} 个月` : ' · 全年累计'}
                  </span>
                </div>
                {currentRidge && (
                  <svg key={`ridge-${safeIndex}`} viewBox="-16 -68 296 96" className="cc-yr-ridge-svg" aria-hidden="true">
                    <line x1="-10" y1="0" x2="274" y2="0" stroke={INK_MUTED} strokeOpacity="0.3" strokeWidth="0.8" />
                    <g className="cc-yr-flow-reveal" style={{ '--flow-delay': '260ms' }}>
                      {currentRidge.paths.map((p) => (
                        <path
                          key={p.key}
                          d={p.d}
                          fill="none"
                          stroke={RIBBON_INKS[safeIndex % RIBBON_INKS.length]}
                          strokeWidth={p.lead ? 1.35 : 0.65}
                          opacity={p.lead ? 0.88 : 0.38}
                        />
                      ))}
                      {currentRidge.paths[0] && (
                        <path
                          d={currentRidge.paths[0].d}
                          pathLength="1"
                          fill="none"
                          stroke={RIBBON_INKS[safeIndex % RIBBON_INKS.length]}
                          strokeWidth="1.9"
                          className="cc-yr-live-stroke is-auto"
                          style={{ '--trace-delay': '460ms' }}
                        />
                      )}
                    </g>
                    {currentRidge.dots.map((d) => (
                      <g key={d.month}>
                        <circle
                          cx={d.x}
                          cy={d.y}
                          r={d.value > 0 ? (d.isPeak ? 3 : 2) : 1}
                          fill={d.isPeak ? CINNABAR : RIBBON_INKS[safeIndex % RIBBON_INKS.length]}
                          className={d.isPeak ? 'cc-yr-ink-point' : undefined}
                          style={d.isPeak ? { '--point-delay': '880ms' } : undefined}
                        />
                        <text x={d.x} y="16" textAnchor="middle" className="cc-yr-ridge-month">
                          {String(d.month).padStart(2, '0')}
                        </text>
                      </g>
                    ))}
                  </svg>
                )}
              </div>
            )}

            {review.partnerSeries.length > 1 && (
              <div className="cc-yr-partner-strip">
                {review.partnerSeries.slice(0, 4).map((p) => (
                  <span key={p.key} className="cc-yr-partner-chip">
                    <strong>{p.label}</strong>
                    <span>{p.count} 回合</span>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="cc-yr-exec-right">
            {lanes.length > 0 ? (
              <div className="cc-yr-sankey-board">
                <div className="cc-yr-lane-table-head" aria-hidden="true">
                  <span className="cc-yr-sankey-head-spacer" />
                  <div className="cc-yr-lane-cols-head">
                    <span className="is-col-dot" />
                    <span>能力与流向</span>
                    <span className="is-col-spark">12 月节律</span>
                    <span className="is-col-num">次数</span>
                    <span className="is-col-num">占比</span>
                  </div>
                </div>

                <div className="cc-yr-sankey-stage" style={{ '--lane-count': lanes.length }}>
                  <svg
                    viewBox={`0 0 320 ${sankeyHeight}`}
                    preserveAspectRatio="none"
                    className="cc-yr-sankey-svg"
                    aria-hidden="true"
                  >
                    <defs>
                      {ribbons.map((rb, idx) => {
                        const color = RIBBON_INKS[idx % RIBBON_INKS.length];
                        const isFocused = idx === safeIndex;
                        return (
                          <linearGradient
                            key={`dye-${rb.index}`}
                            id={`yr-sankey-dye-${idx}`}
                            x1="0"
                            y1="0"
                            x2="1"
                            y2="0"
                          >
                            <stop offset="0%" style={{ stopColor: color, stopOpacity: isFocused ? 0.14 : 0.06 }} />
                            <stop offset="26%" style={{ stopColor: color, stopOpacity: isFocused ? 0.28 : 0.12 }} />
                            <stop offset="54%" style={{ stopColor: color, stopOpacity: isFocused ? 0.36 : 0.16 }} />
                            <stop offset="80%" style={{ stopColor: color, stopOpacity: isFocused ? 0.25 : 0.11 }} />
                            <stop offset="100%" style={{ stopColor: color, stopOpacity: isFocused ? 0.16 : 0.07 }} />
                          </linearGradient>
                        );
                      })}
                    </defs>
                    {ribbons.map((rb, idx) => {
                      const color = RIBBON_INKS[idx % RIBBON_INKS.length];
                      const isFocused = idx === safeIndex;
                      const midFilament = rb.filaments[Math.floor(rb.filaments.length / 2)] || rb.filaments[0];
                      const upperFilament = rb.filaments[Math.max(0, Math.floor(rb.filaments.length / 3))] || midFilament;
                      const lowerFilament = rb.filaments[Math.min(rb.filaments.length - 1, Math.ceil((rb.filaments.length * 2) / 3))] || midFilament;
                      return (
                        <g
                          key={rb.index}
                          data-sankey-lane={idx}
                          data-target-y={rb.centerY}
                          className={`cc-yr-sankey-band ${isFocused ? 'is-focused' : ''}`}
                          style={{ '--flow-delay': `${280 + idx * 105}ms` }}
                          opacity={isFocused ? 1 : 0.64}
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectLane(idx);
                          }}
                        >
                          <path d={rb.areaD} fill={`url(#yr-sankey-dye-${idx})`} />
                          {rb.filaments.map((fl, fIdx) => (
                            <path
                              key={fIdx}
                              d={fl.d}
                              fill="none"
                              stroke={color}
                              strokeWidth={fl.edge ? 0.85 : 0.52}
                              opacity={fl.edge ? 0.8 : 0.42}
                            />
                          ))}
                          {midFilament && (
                            <path
                              d={midFilament.d}
                              pathLength="1"
                              fill="none"
                              stroke={color}
                              strokeWidth={isFocused ? 1.85 : 1.25}
                              className="cc-yr-flow-stream"
                              style={{ '--stream-delay': `${520 + idx * 240}ms` }}
                            />
                          )}
                          {lowerFilament && (
                            <path
                              d={lowerFilament.d}
                              pathLength="1"
                              fill="none"
                              stroke={color}
                              strokeWidth={isFocused ? 1.35 : 0.95}
                              className="cc-yr-flow-stream is-secondary"
                              style={{ '--stream-delay': `${1180 + idx * 270}ms` }}
                            />
                          )}
                          {isFocused && upperFilament && (
                            <path
                              d={upperFilament.d}
                              pathLength="1"
                              fill="none"
                              stroke={CINNABAR}
                              strokeWidth="1.3"
                              className="cc-yr-flow-stream is-accent"
                              style={{ '--stream-delay': '840ms' }}
                            />
                          )}
                        </g>
                      );
                    })}
                  </svg>

                  <div className="cc-yr-lane-list" role="group" aria-label="能力流向与月度分布">
                    {lanes.map((lane, idx) => {
                      const isSelected = idx === safeIndex;
                      const color = RIBBON_INKS[idx % RIBBON_INKS.length];
                      const pct = Math.max(1, Math.round((lane.count * 100) / totalCount));
                      return (
                        <button
                          key={lane.key || lane.label}
                          type="button"
                          className={`cc-yr-lane-row ${isSelected ? 'is-selected' : ''}`}
                          style={{ '--cue-delay': `${280 + idx * 72}ms` }}
                          aria-pressed={isSelected ? 'true' : 'false'}
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectLane(idx);
                          }}
                        >
                          <span className="cc-yr-lane-indicator" style={{ backgroundColor: color }} aria-hidden="true" />
                          <span className="cc-yr-lane-name" style={{ color }}>{lane.label}</span>
                          <span className="cc-yr-lane-spark" aria-hidden="true">
                            {Array.isArray(lane.monthly) && lane.monthly.length === 12
                              ? lane.monthly.map((v, mIdx) => {
                                  const h = v > 0 ? Math.max(3, Math.round(20 * Math.sqrt(v / monthlyMax))) : 2;
                                  return (
                                    <i
                                      key={mIdx}
                                      className="cc-yr-spark-bar"
                                      style={{
                                        height: `${h}px`,
                                        backgroundColor: color,
                                        opacity: v > 0 ? 0.78 : 0.18,
                                        '--spark-delay': `${420 + idx * 56 + mIdx * 20}ms`,
                                      }}
                                    />
                                  );
                                })
                              : null}
                          </span>
                          <span className="cc-yr-lane-count">{lane.count.toLocaleString('en-US')}</span>
                          <span className="cc-yr-lane-share" style={{ color }}>{pct}%</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            ) : (
              <div className="cc-yr-channel-ledger">
                <p>当前账号已接入外部消息入口，新一年发出的指令与工具执行都会在此汇成流向谱。</p>
              </div>
            )}
          </div>
        </div>
      </div>
    </figure>
  );
}

function ArchiveManuscriptSheet({ review, isRedacted }) {
  const redactedTotal = countRedactedTitles(review);
  const hasDeliverables = review.chapters.has('deliverables');
  const hasMemory = review.chapters.has('memory');
  const hasEvolution = review.chapters.has('evolution');

  const deliverableItems = [
    { label: '往返文件交付', value: review.deliverables.filesCount, unit: '份' },
    { label: '本年最后在线修订的 Office 附件', value: review.deliverables.officeRevisions, unit: '份' },
    { label: '带批注审阅记录', value: review.deliverables.annotatedReviews, unit: '次' },
    { label: '视觉与图像协作', value: review.deliverables.imagesCount, unit: '张' },
    { label: '语音沟通记录', value: review.deliverables.voiceCount, unit: '条' },
    { label: '归档项目总数', value: review.deliverables.projectsCount, unit: '个' },
  ].filter((item) => item.value > 0);

  return (
    <figure className="cc-yr-sheet cc-yr-sheet--stationery cc-yr-sheet--archive">
      <div className="cc-yr-backing-leaf" aria-hidden="true" />
      <div className="cc-yr-paper-leaf cc-yr-archive-leaf">
        <header className="cc-yr-archive-head">
          <CatsCoFolioMark size={24} />
          <h3 className="cc-yr-serif-headline">这一年留下的作品与记忆</h3>
        </header>

        {!isRedacted && review.projectSeries.length > 0 && (
          <section className="cc-yr-project-ridges" aria-label="反复推进的项目">
            <div className="cc-yr-project-axis-head" aria-hidden="true">
              <span>长线推进课题</span>
              <span className="cc-yr-project-months-guide">01 · · · 06 · · · 12</span>
            </div>
            {review.projectSeries.slice(0, 3).map((proj, idx) => {
              const ridge = buildRidgeStrands(proj.monthly, 34, 24, 5);
              const color = RIBBON_INKS[idx % RIBBON_INKS.length];
              return (
                <div key={proj.label} className="cc-yr-project-ridge-row">
                  <div className="cc-yr-project-ridge-meta">
                    <strong style={{ color }}>{proj.label}</strong>
                    <span>跨越 {proj.months} 个月 · {proj.count} 回合</span>
                  </div>
                  <svg viewBox="-12 -40 288 50" className="cc-yr-mini-ridge" aria-hidden="true">
                    <line x1="-6" y1="0" x2="270" y2="0" stroke={INK_MUTED} strokeOpacity="0.22" strokeWidth="0.75" />
                    <g className="cc-yr-flow-reveal" style={{ '--flow-delay': `${340 + idx * 170}ms` }}>
                      {ridge.paths.map((p) => (
                        <path
                          key={p.key}
                          d={p.d}
                          fill="none"
                          stroke={color}
                          strokeWidth={p.lead ? 1.3 : 0.58}
                          opacity={p.lead ? 0.88 : 0.36}
                        />
                      ))}
                      {ridge.paths[0] && (
                        <path
                          d={ridge.paths[0].d}
                          pathLength="1"
                          fill="none"
                          stroke={color}
                          strokeWidth="1.85"
                          className="cc-yr-live-stroke is-auto"
                          style={{ '--trace-delay': `${560 + idx * 190}ms` }}
                        />
                      )}
                    </g>
                    {ridge.dots.filter((d) => d.isPeak).map((d) => (
                      <circle
                        key={d.month}
                        cx={d.x}
                        cy={d.y}
                        r="2.8"
                        fill={CINNABAR}
                        className="cc-yr-ink-point"
                        style={{ '--point-delay': `${920 + idx * 190}ms` }}
                      />
                    ))}
                  </svg>
                </div>
              );
            })}
          </section>
        )}

        {hasDeliverables && (
          <section className="cc-yr-archive-block" data-chapter="deliverables">
            <h4 className="cc-yr-archive-subhead">交付与在线修订</h4>
            <dl className="cc-yr-archive-grid">
              {deliverableItems.map((item) => (
                <div key={item.label} className="cc-yr-archive-stat">
                  <dt>{item.label}</dt>
                  <dd>
                    <strong>{item.value.toLocaleString('en-US')}</strong>
                    {' '}
                    <span>{item.unit}</span>
                  </dd>
                </div>
              ))}
            </dl>

            {!isRedacted && (review.deliverables.projectNames.length > 0 || review.deliverables.taskHighlights.length > 0) && (
              <div className="cc-yr-tag-group">
                {review.deliverables.projectNames.map((name) => (
                  <span key={`proj-${name}`} className="cc-yr-manuscript-tag is-project">{name}</span>
                ))}
                {review.deliverables.taskHighlights.map((title) => (
                  <span key={`task-${title}`} className="cc-yr-manuscript-tag">{title}</span>
                ))}
              </div>
            )}
          </section>
        )}

        {hasMemory && (
          <section className="cc-yr-archive-block" data-chapter="memory">
            <h4 className="cc-yr-archive-subhead">沉淀的长期记忆</h4>
            <p className="cc-yr-archive-line">
              共沉淀 <strong>{review.memory.wikiCount}</strong> 篇工作记忆知识库
              {review.execution.memoryActions > 0 ? ` · 唤醒历史记忆 ${review.execution.memoryActions} 次` : ''}
            </p>
            {!isRedacted && review.memory.wikiTitles.length > 0 && (
              <div className="cc-yr-tag-group">
                {review.memory.wikiTitles.map((title) => (
                  <span key={`wiki-${title}`} className="cc-yr-manuscript-tag is-memory">{title}</span>
                ))}
              </div>
            )}
          </section>
        )}

        {hasEvolution && (
          <section className="cc-yr-archive-block" data-chapter="evolution">
            <h4 className="cc-yr-archive-subhead">工作流与技能进化</h4>
            <p className="cc-yr-archive-line">
              拥有 <strong>{review.evolution.ownedBotsCount}</strong>{'\u00A0'}位专属 AI 员工
              {review.evolution.skillEvolutions > 0 ? ` · 完成 ${review.evolution.skillEvolutions}\u00A0次技能打磨` : ''}
              {review.evolution.skillPublications > 0 ? ` · 发布共享技能 ${review.evolution.skillPublications}\u00A0项` : ''}
              {review.collaborativeGroups > 0 ? ` · 参与多方协作群组 ${review.collaborativeGroups}\u00A0个` : ''}
            </p>
          </section>
        )}

        {isRedacted && redactedTotal > 0 && (
          <p className="cc-yr-redacted-note" role="status">
            已隐去 {redactedTotal} 项私密项目、任务与记忆标题，仅保留聚合统计数字。
          </p>
        )}
      </div>
    </figure>
  );
}

function RevisitDialSheet({ review, isRedacted }) {
  const rev = review.revisit;
  if (!rev) return null;
  const totalDays = review.dailyTurns.length || 365;
  const gapRatio = Math.min(0.92, Math.max(0.04, rev.gapDays / totalDays));
  const tau = Math.PI * 2;
  const polar = (u, r) => [
    Number((Math.sin(u * tau) * r).toFixed(2)),
    Number((-Math.cos(u * tau) * r).toFixed(2)),
  ];

  const strands = [];
  for (let j = 0; j < 52; j += 1) {
    const t = j / 51;
    let d = '';
    for (let k = 0; k <= 120; k += 1) {
      const f = k / 120;
      const u = gapRatio / 2 + f * (1 - gapRatio);
      const rad = 110 + 36 * t
        + 13 * Math.sin(f * tau * 3 + t * 4.9) * Math.sin(f * Math.PI)
        + 5 * Math.cos(f * tau * 6 - t * 3.3);
      const [px, py] = polar(u, rad);
      d += `${k === 0 ? 'M' : 'L'}${px},${py}`;
    }
    strands.push({
      key: j,
      d,
      color: interpolateSpectrumInk(t),
    });
  }

  const seenDays = new Set(Array.isArray(rev.activeDays) ? rev.activeDays : []);
  const rimTicks = [];
  for (let i = 0; i < totalDays; i += 1) {
    const d = (i + (rev.startDay || 0)) % totalDays;
    const q = (d - (rev.startDay || 0)) / totalDays - gapRatio / 2;
    const on = seenDays.has(d);
    const [x1, y1] = polar(q, on ? 158 : 162);
    const [x2, y2] = polar(q, on ? 171 : 165.5);
    rimTicks.push({
      key: i,
      on,
      delayMs: 320 + Math.round((1280 * i) / totalDays),
      x1,
      y1,
      x2,
      y2,
    });
  }

  const startPt = polar(-gapRatio / 2, 144);
  const endPt = polar(gapRatio / 2, 144);
  const largeArc = gapRatio > 0.5 ? 1 : 0;

  return (
    <figure className="cc-yr-sheet cc-yr-sheet--plate">
      <div className="cc-yr-paper-plate">
        <h3 className="cc-yr-serif-headline cc-yr-cue-line" style={{ '--cue-delay': '320ms' }}>
          {isRedacted ? '长线工作主题的再次拾起' : rev.label}
        </h3>
        <div className="cc-yr-ring-visual">
          <svg viewBox="-210 -210 420 420" className="cc-yr-revisit-svg" aria-hidden="true">
            <g className="cc-yr-turn-etching">
              <g className="cc-yr-ring-drift">
                {strands.map((s) => (
                  <path
                    key={s.key}
                    d={s.d}
                    className="cc-yr-ring-strand"
                    style={{ '--strand-delay': `${280 + s.key * 16}ms` }}
                    fill="none"
                    stroke={s.color}
                    strokeWidth={s.key % 6 === 0 ? 1.05 : 0.62}
                    opacity="0.58"
                  />
                ))}
              </g>
            </g>
            <g className="cc-yr-revisit-rim">
              {rimTicks.map((tk) => (
                <line
                  key={tk.key}
                  x1={tk.x1}
                  y1={tk.y1}
                  x2={tk.x2}
                  y2={tk.y2}
                  className="cc-yr-ring-tick"
                  style={{ '--tick-delay': `${tk.delayMs}ms` }}
                  stroke={tk.on ? CINNABAR : PAPER_BLUE}
                  strokeWidth={tk.on ? 1.55 : 0.8}
                  opacity={tk.on ? 0.92 : 0.36}
                  strokeLinecap="round"
                />
              ))}
            </g>
            <path
              d={`M${startPt[0]},${startPt[1]} A144,144 0 ${largeArc} 1 ${endPt[0]},${endPt[1]}`}
              pathLength="1"
              className="cc-yr-trace-gap"
              fill="none"
              stroke={CINNABAR}
              strokeWidth="1.95"
              strokeLinecap="round"
            />
            <circle
              cx={startPt[0]}
              cy={startPt[1]}
              r="11"
              fill="none"
              stroke={PAPER_BLUE}
              strokeWidth="1.15"
              className="cc-yr-pin-ripple"
              style={{ '--pin-delay': '440ms' }}
            />
            <circle
              cx={endPt[0]}
              cy={endPt[1]}
              r="12"
              fill="none"
              stroke={CINNABAR}
              strokeWidth="1.25"
              className="cc-yr-pin-ripple"
              style={{ '--pin-delay': '1540ms' }}
            />
            <circle
              cx={endPt[0]}
              cy={endPt[1]}
              r="16"
              fill="none"
              stroke={CINNABAR}
              strokeWidth="0.95"
              className="cc-yr-pin-ripple"
              style={{ '--pin-delay': '1820ms' }}
            />
            <circle
              cx={startPt[0]}
              cy={startPt[1]}
              r="4.8"
              fill={PAPER_BLUE}
              className="cc-yr-pin-land"
              style={{ '--pin-delay': '390ms' }}
            />
            <circle
              cx={endPt[0]}
              cy={endPt[1]}
              r="5.2"
              fill={CINNABAR}
              className="cc-yr-pin-land"
              style={{ '--pin-delay': '1490ms' }}
            />
          </svg>
          <div className="cc-yr-ring-center">
            <span className="cc-yr-ring-sub cc-yr-cue-line" style={{ '--cue-delay': '420ms' }}>时隔</span>
            <strong className="cc-yr-ring-count cc-yr-cue-line" style={{ '--cue-delay': '560ms' }}>
              {rev.gapDays}
            </strong>
            <span
              className="cc-yr-ring-unit cc-yr-cue-line"
              style={{ color: CINNABAR, '--cue-delay': '720ms' }}
            >
              天后重拾推进
            </span>
          </div>
        </div>

        <div className="cc-yr-revisit-pair">
          <div className="cc-yr-cue-line" style={{ '--cue-delay': '640ms' }}>
            <span className="cc-yr-revisit-date" style={{ color: PAPER_BLUE }}>
              {formatChineseDate(rev.startDate) || dayIndexToDateLabel(review.year, rev.startDay)}
            </span>
            <p>{isRedacted ? '首次阶段推进记录' : (rev.beforeTitle || rev.label)}</p>
          </div>
          <div className="cc-yr-cue-line" style={{ '--cue-delay': '1560ms' }}>
            <span className="cc-yr-revisit-date" style={{ color: CINNABAR }}>
              {formatChineseDate(rev.endDate) || dayIndexToDateLabel(review.year, rev.endDay)}
            </span>
            <p>{isRedacted ? '后续接力推进记录' : (rev.afterTitle || rev.label)}</p>
          </div>
        </div>
      </div>
    </figure>
  );
}

function CrossMonthChainTrifold({ review, isRedacted }) {
  const stops = review.journey;
  if (!stops || stops.length < 2) return null;
  const spanDays = Math.max(1, stops[stops.length - 1].day - stops[0].day);
  const count = stops.length;
  const xAt = (i) => ((i + 0.5) / count) * 1200;
  const maxDt = Math.max(1, ...stops.slice(1).map((s, i) => s.day - stops[i].day));
  const totalYearDays = Math.max(365, review.dailyTurns.length || 365);
  const regPad = 76;
  const regSpan = 1200 - regPad * 2;
  const dayToAxisX = (dayIdx) => (
    regPad + (regSpan * Math.max(0, Math.min(totalYearDays - 1, dayIdx))) / (totalYearDays - 1)
  );
  const axisStartX = dayToAxisX(stops[0].day);
  const axisEndX = Math.max(axisStartX + 1, dayToAxisX(stops[stops.length - 1].day));

  const segments = [];
  for (let i = 0; i < count - 1; i += 1) {
    const dt = Math.max(1, stops[i + 1].day - stops[i].day);
    const x0 = xAt(i);
    const w = xAt(i + 1) - x0;
    const amp = (72 + (62 * dt) / maxDt) * (i % 2 === 0 ? 1 : -1);
    const filaments = [];
    for (let j = 0; j < 52; j += 1) {
      const q = j / 51;
      const dx = 0.11 + 0.29 * q + 0.065 * Math.sin(q * 6.28);
      const h1 = amp * (1.66 - 2.18 * q + 0.26 * Math.sin(q * 6.28));
      const h2 = amp * (2.22 * q - 1.08 + 0.38 * Math.sin(q * 5.68));
      const bandT = (i + q) / Math.max(1, count - 1);
      filaments.push({
        d: `M${x0.toFixed(1)},172 C${(x0 + w * dx).toFixed(1)},${(172 + h1).toFixed(1)} ${(x0 + w * (1 - dx)).toFixed(1)},${(172 + h2).toFixed(1)} ${(x0 + w).toFixed(1)},172`,
        stroke: interpolateSpectrumInk(bandT),
        major: j % 8 === 0,
      });
    }
    segments.push({
      key: i,
      dt,
      midX: x0 + w / 2,
      filaments,
      leadD: filaments[Math.floor(filaments.length / 2)]?.d,
      echoD: filaments[Math.floor(filaments.length / 3)]?.d,
    });
  }

  return (
    <figure className="cc-yr-sheet cc-yr-sheet--trifold">
      <div className="cc-yr-trifold-paper cc-yr-chain-paper">
        <div className="cc-yr-trifold-creases" aria-hidden="true">
          <span className="is-fold-1" />
          <span className="is-fold-2" />
        </div>

        <div className="cc-yr-chain-unfold">
          <header className="cc-yr-chain-head">
            <h3 className="cc-yr-chain-span cc-yr-cue-line" style={{ '--cue-delay': '320ms' }}>
              跨越 {spanDays} 天
            </h3>
            <p className="cc-yr-chain-lead cc-yr-cue-line" style={{ '--cue-delay': '460ms' }}>
              有些工作隔了数月，依然彼此呼应
            </p>
          </header>

          <div className="cc-yr-chain-track-scroll">
            <div className="cc-yr-chain-track" style={{ '--stop-count': count }}>
              <svg viewBox="0 0 1200 364" className="cc-yr-chain-svg" aria-hidden="true">
                <defs>
                  <linearGradient
                    id="yr-chain-axis-grad"
                    gradientUnits="userSpaceOnUse"
                    x1={axisStartX}
                    y1="336"
                    x2={axisEndX}
                    y2="336"
                  >
                    <stop offset="0%" style={{ stopColor: 'var(--yr-spec-1)' }} />
                    <stop offset="50%" style={{ stopColor: 'var(--yr-spec-3)' }} />
                    <stop offset="100%" style={{ stopColor: 'var(--yr-ink-peak)' }} />
                  </linearGradient>
                </defs>
                {segments.map((seg, idx) => {
                  const segColor = idx % 2 === 0 ? PAPER_BLUE : CINNABAR;
                  const segDelay = 480 + idx * 520;
                  return (
                    <g key={seg.key}>
                      <g className="cc-yr-flow-reveal" style={{ '--flow-delay': `${segDelay}ms` }}>
                        {seg.filaments.map((fl, fIdx) => (
                          <path
                            key={fIdx}
                            d={fl.d}
                            fill="none"
                            stroke={fl.stroke}
                            strokeWidth={fl.major ? 1.18 : 0.56}
                            opacity={fl.major ? 0.68 : 0.44}
                          />
                        ))}
                        {seg.leadD && (
                          <path
                            d={seg.leadD}
                            pathLength="1"
                            fill="none"
                            stroke={segColor}
                            strokeWidth="2.15"
                            className="cc-yr-live-stroke is-auto"
                            style={{ '--trace-delay': `${segDelay + 90}ms` }}
                          />
                        )}
                        {seg.echoD && (
                          <path
                            d={seg.echoD}
                            pathLength="1"
                            fill="none"
                            stroke={CINNABAR}
                            strokeWidth="1.25"
                            className="cc-yr-live-stroke is-auto"
                            style={{ '--trace-delay': `${segDelay + 260}ms` }}
                          />
                        )}
                      </g>
                      <text
                        x={seg.midX}
                        y="272"
                        textAnchor="middle"
                        className="cc-yr-chain-gap cc-yr-cue-line"
                        style={{ '--cue-delay': `${segDelay + 220}ms` }}
                      >
                        <tspan className="cc-yr-chain-gap-num">+{seg.dt}</tspan>
                        {' '}
                        天
                      </text>
                    </g>
                  );
                })}
                {stops.map((stop, idx) => {
                  const cx = xAt(idx);
                  const color = idx === 0 ? PAPER_BLUE : CINNABAR;
                  const pinDelay = 360 + idx * 520;
                  return (
                    <g key={`${stop.day}-${idx}`}>
                      <line
                        x1={cx}
                        y1="172"
                        x2={cx}
                        y2="292"
                        stroke={INK_MUTED}
                        strokeOpacity="0.38"
                        strokeWidth="1"
                        strokeDasharray="2.5 3.5"
                        className="cc-yr-cue-line"
                        style={{ '--cue-delay': `${pinDelay + 70}ms` }}
                      />
                      <circle
                        cx={cx}
                        cy="172"
                        r="17"
                        fill="none"
                        stroke={color}
                        strokeWidth="1.25"
                        className="cc-yr-pin-ripple"
                        style={{ '--pin-delay': `${pinDelay + 40}ms` }}
                      />
                      <g className="cc-yr-pin-land" style={{ '--pin-delay': `${pinDelay}ms` }}>
                        <circle cx={cx} cy="172" r="10.5" fill="var(--yr-paper)" stroke={color} strokeWidth="1.45" />
                        <circle cx={cx} cy="172" r="5.2" fill={color} />
                      </g>
                    </g>
                  );
                })}

                {/* Annual timeline register bar along the bottom of the tri-fold */}
                <g className="cc-yr-chain-register" style={{ '--cue-delay': `${520 + (count - 1) * 520}ms` }}>
                  <line x1={regPad} y1="336" x2={1200 - regPad} y2="336" stroke={INK_MUTED} strokeOpacity="0.34" strokeWidth="1.05" />
                  <line
                    x1={axisStartX}
                    y1="336"
                    x2={axisEndX}
                    y2="336"
                    stroke="url(#yr-chain-axis-grad)"
                    strokeWidth="3.2"
                    strokeLinecap="round"
                    className="cc-yr-rule-draw"
                  />
                  {review.hasDailyTurns && review.dailyTurns.map((turns, dIdx) => {
                    if (turns <= 0 && dIdx % 7 !== 0) return null;
                    const ux = dayToAxisX(dIdx);
                    return (
                      <line
                        key={dIdx}
                        x1={ux}
                        y1="332"
                        x2={ux}
                        y2={turns > 0 ? 321 : 328}
                        stroke={turns > 0 ? PAPER_BLUE : TICK_MUTED}
                        strokeWidth={turns > 0 ? 1.2 : 0.8}
                        opacity={turns > 0 ? 0.78 : 0.4}
                      />
                    );
                  })}
                  {stops.map((s, idx) => (
                    <circle
                      key={`reg-${s.day}-${idx}`}
                      cx={dayToAxisX(s.day)}
                      cy="336"
                      r="4.3"
                      fill={idx === 0 ? PAPER_BLUE : CINNABAR}
                    />
                  ))}
                </g>
              </svg>

              <div className="cc-yr-chain-stops">
                {stops.map((stop, idx) => (
                  <div
                    key={`${stop.date}-${idx}`}
                    className="cc-yr-chain-stop cc-yr-cue-line"
                    style={{ '--cue-delay': `${430 + idx * 520}ms` }}
                  >
                    <span className={/\p{Script=Han}/u.test(stop.date) ? 'cc-yr-revisit-date' : 'cc-yr-chain-date'}>
                      {stop.date}
                    </span>
                    <strong>{isRedacted ? `阶段里程碑 #${idx + 1}` : stop.title}</strong>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <p className="cc-yr-trifold-hint cc-yr-cue-line" style={{ '--cue-delay': `${640 + (count - 1) * 520}ms` }}>
            {stops.length} 个阶段节点相连 · 全年共有 {Math.max(1, review.crossMonthLinks)} 条跨月持续推进的主线
          </p>
        </div>
      </div>
    </figure>
  );
}

function PosterPrintSheet({
  review,
  onCopySummary,
  onExportPoster,
  copied,
  exporting,
}) {
  const redactedCount = countRedactedTitles(review);
  return (
    <figure className="cc-yr-sheet cc-yr-sheet--poster">
      <div className="cc-yr-poster-gallery">
        <div className="cc-yr-poster-frame">
          <PosterPreviewCanvas review={review} />
        </div>
        <div className="cc-yr-poster-caption">
          <p className="cc-yr-poster-desc">
            纯聚合数据绘制，默认剥离全部私密项目、任务与知识库标题（已隔离 {redactedCount} 项），可安心保存对外分享。
          </p>
          <div className="cc-yr-poster-actions">
            <button
              type="button"
              className="cc-yr-btn cc-yr-btn-primary"
              data-action="export-share-poster"
              disabled={exporting}
              onClick={onExportPoster}
            >
              <Download size={15} strokeWidth={1.8} aria-hidden="true" />
              <span>{exporting ? '正在冲印…' : '保存分享长图'}</span>
            </button>
            <button
              type="button"
              className="cc-yr-btn cc-yr-btn-secondary"
              data-action="copy-share-summary"
              onClick={onCopySummary}
            >
              {copied ? <Check size={15} strokeWidth={1.9} aria-hidden="true" /> : <Copy size={15} strokeWidth={1.8} aria-hidden="true" />}
              <span>{copied ? '已复制摘要' : '复制分享摘要'}</span>
            </button>
          </div>
        </div>
      </div>
    </figure>
  );
}

function AtlasMapTrifold({
  review,
  acts,
  portrait,
  previewExport,
  showDaily,
  onJumpToAct,
  onHoverDetail,
}) {
  const atlasRootRef = useRef(null);
  const heatmap = useMemo(
    () => (review.hasDailyTurns ? buildActivityHeatmapMatrix(review.year, review.dailyTurns) : null),
    [review.dailyTurns, review.hasDailyTurns, review.year],
  );
  const strands = useMemo(() => buildGuillocheStrands(52, 200, 142), []);
  const orbitStrands = useMemo(
    () => [0, 13, 26, 39].map((idx) => strands[idx]).filter(Boolean),
    [strands],
  );
  const atlasModel = useMemo(() => buildYearReviewAtlasModel(review, acts), [acts, review]);
  const monthSeries = atlasModel.monthSeries;
  const peakVal = Math.max(1, ...monthSeries);
  const totalTurns = review.userMessages + review.partnerReplies;
  const maxMonthActive = Math.max(1, ...review.monthlyActiveDays);
  const activeHeatCells = heatmap
    ? ((!previewExport || showDaily) ? heatmap.dailyCells : heatmap.weeklyCells)
    : [];

  const renderTileVisual = (tile) => {
    switch (tile.kind) {
      case 'heatmap':
        return (
          <svg viewBox="0 0 248 44" className="cc-yr-atlas-mini-svg" aria-hidden="true">
            <g className="cc-yr-atlas-heatmap-reveal">
              {activeHeatCells.map((cell, idx) => (
                <rect
                  key={cell.key ?? cell.day ?? idx}
                  x={4 + cell.col * 4.45}
                  y={3 + cell.row * 5.2}
                  width="3.65"
                  height="4.2"
                  rx="0.7"
                  className={cell.level > 0 ? 'cc-yr-week-ink' : undefined}
                  style={cell.level > 0 ? { '--week-delay': `${cell.col * 11}ms` } : undefined}
                  fill={HEAT_COLORS[cell.level] || HEAT_COLORS[0]}
                />
              ))}
            </g>
          </svg>
        );
      case 'monthly-strip':
        return (
          <svg viewBox="0 0 228 44" className="cc-yr-atlas-mini-svg" aria-hidden="true">
            <g className="cc-yr-atlas-heatmap-reveal">
              {review.monthlyActiveDays.map((days, mIdx) => {
                const level = days > 0 ? Math.max(1, Math.min(5, Math.ceil((days * 5) / maxMonthActive))) : 0;
                return (
                  <rect
                    key={mIdx}
                    x={8 + mIdx * 18}
                    y="13"
                    width="14"
                    height="18"
                    rx="2.5"
                    className={level > 0 ? 'cc-yr-week-ink' : undefined}
                    style={level > 0 ? { '--week-delay': `${mIdx * 36}ms` } : undefined}
                    fill={HEAT_COLORS[level] || HEAT_COLORS[0]}
                  />
                );
              })}
            </g>
          </svg>
        );
      case 'ridge': {
        const ridge = buildRidgeStrands(monthSeries, 32, 19, 4);
        const peakIdx = Math.max(0, (review.busiestMonth || 1) - 1);
        const peakDot = ridge.dots[peakIdx];
        return (
          <svg viewBox="-10 -38 232 46" className="cc-yr-atlas-mini-svg" aria-hidden="true">
            {ridge.paths.map((p) => (
              <path
                key={p.key}
                d={p.d}
                fill="none"
                stroke={PAPER_BLUE}
                strokeWidth={p.lead ? 1.3 : 0.55}
                opacity={p.lead ? 0.85 : 0.36}
              />
            ))}
            {ridge.paths[0] && (
              <path
                d={ridge.paths[0].d}
                pathLength="1"
                fill="none"
                stroke={CINNABAR}
                strokeWidth="1.9"
                className="cc-yr-live-stroke"
                style={{ '--trace-delay': '0ms' }}
              />
            )}
            {peakDot && (
              <circle
                cx={peakDot.x}
                cy={peakDot.y}
                r="3.2"
                fill={CINNABAR}
                className="cc-yr-ink-point"
                style={{ '--point-delay': `${peakIdx * 45}ms` }}
              />
            )}
          </svg>
        );
      }
      case 'sankey': {
        const miniRibbons = buildSankeyRibbons(
          review.toolSeries.length > 0 ? review.toolSeries.slice(0, 4) : [{ count: 1 }],
          220,
          22,
          4,
          38,
          24,
        );
        return (
          <svg viewBox="0 0 224 44" className="cc-yr-atlas-mini-svg" aria-hidden="true">
            {miniRibbons.map((rb, idx) => {
              const color = RIBBON_INKS[idx % RIBBON_INKS.length];
              const traceFilament = rb.filaments[Math.floor(rb.filaments.length / 2)] || rb.filaments[0];
              return (
                <g key={rb.index}>
                  <path d={rb.areaD} fill={color} fillOpacity="0.18" />
                  {rb.filaments.map((fl, fIdx) => (
                    <path
                      key={fIdx}
                      d={fl.d}
                      fill="none"
                      stroke={color}
                      strokeWidth="0.6"
                      opacity="0.7"
                    />
                  ))}
                  {traceFilament && (
                    <path
                      d={traceFilament.d}
                      pathLength="1"
                      fill="none"
                      stroke={color}
                      strokeWidth="1.6"
                      className="cc-yr-live-stroke"
                      style={{ '--trace-delay': `${idx * 75}ms` }}
                    />
                  )}
                </g>
              );
            })}
          </svg>
        );
      }
      case 'deliverables':
        return (
          <svg viewBox="0 0 224 44" className="cc-yr-atlas-mini-svg" aria-hidden="true">
            <path
              d="M22,13 L204,13 M22,31 L204,31"
              pathLength="1"
              fill="none"
              stroke={PAPER_BLUE}
              strokeWidth="1.1"
              className="cc-yr-live-stroke"
              style={{ '--trace-delay': '60ms' }}
            />
            {Array.from({ length: 16 }, (_, idx) => {
              const col = idx % 8;
              const row = Math.floor(idx / 8);
              const active = (idx % 3 === 0) || idx < Math.min(16, atlasModel.deliverableTotal);
              return (
                <circle
                  key={idx}
                  cx={22 + col * 26}
                  cy={13 + row * 18}
                  r={active ? 4.2 : 2}
                  fill={idx === 5 ? CINNABAR : (active ? PAPER_BLUE : TICK_MUTED)}
                  className={active ? 'cc-yr-ink-point' : undefined}
                  style={active ? { '--point-delay': `${col * 55 + row * 40}ms` } : undefined}
                />
              );
            })}
          </svg>
        );
      case 'memory':
        return (
          <svg viewBox="0 0 224 44" className="cc-yr-atlas-mini-svg" aria-hidden="true">
            <path
              d="M28,22 C74,8 150,36 196,22"
              pathLength="1"
              fill="none"
              stroke={SPRUCE}
              strokeWidth="1.25"
              className="cc-yr-live-stroke"
              style={{ '--trace-delay': '80ms' }}
            />
            {Array.from({ length: 24 }, (_, idx) => {
              const col = idx % 8;
              const row = Math.floor(idx / 8);
              const active = (row + col) % 3 === 0;
              return (
                <circle
                  key={idx}
                  cx={28 + col * 24}
                  cy={9 + row * 13}
                  r={active ? 3.4 : 1.8}
                  fill={active ? PAPER_BLUE : TICK_MUTED}
                  className={active ? 'cc-yr-ink-point' : undefined}
                  style={active ? { '--point-delay': `${col * 60 + row * 25}ms` } : undefined}
                />
              );
            })}
          </svg>
        );
      case 'revisit': {
        const gapDays = review.revisit?.gapDays || 90;
        const gap = Math.min(0.9, Math.max(0.08, gapDays / 365));
        const tauLocal = Math.PI * 2;
        const pMark = (u, rad) => [
          Number((112 + Math.sin(u * tauLocal) * rad).toFixed(1)),
          Number((24 - Math.cos(u * tauLocal) * rad * 0.52).toFixed(1)),
        ];
        const aPt = pMark(-gap / 2, 34);
        const bPt = pMark(gap / 2, 34);
        const arcD = `M${aPt[0]},${aPt[1]} Q112,3 ${bPt[0]},${bPt[1]}`;
        return (
          <svg viewBox="0 0 224 44" className="cc-yr-atlas-mini-svg" aria-hidden="true">
            <path d="M40,28 Q112,42 184,28" fill="none" stroke={PAPER_BLUE} strokeWidth="0.75" opacity="0.55" />
            <path d={arcD} fill="none" stroke={INK_MUTED} strokeWidth="0.9" opacity="0.55" />
            <path
              d={arcD}
              pathLength="1"
              fill="none"
              stroke={CINNABAR}
              strokeWidth="1.8"
              className="cc-yr-live-stroke"
              style={{ '--trace-delay': '110ms' }}
            />
            <circle cx={aPt[0]} cy={aPt[1]} r="3.4" fill={PAPER_BLUE} className="cc-yr-ink-point" style={{ '--point-delay': '0ms' }} />
            <circle cx={bPt[0]} cy={bPt[1]} r="3.6" fill={CINNABAR} className="cc-yr-ink-point" style={{ '--point-delay': '520ms' }} />
          </svg>
        );
      }
      case 'chain':
        return (
          <svg viewBox="0 0 224 44" className="cc-yr-atlas-mini-svg" aria-hidden="true">
            {[-8, -4, 0, 4, 8].map((offset, idx) => (
              <path
                key={idx}
                d={`M18,26 C68,${6 + offset} 108,${40 - offset} 156,${14 + offset * 0.6} C182,${6 - offset * 0.5} 196,26 208,22`}
                fill="none"
                stroke={idx % 2 === 0 ? PAPER_BLUE : CINNABAR}
                strokeWidth="0.65"
                opacity="0.52"
              />
            ))}
            <path
              d="M18,26 C68,6 108,42 156,14 C182,4 196,26 208,22"
              pathLength="1"
              fill="none"
              stroke={CINNABAR}
              strokeWidth="1.8"
              className="cc-yr-live-stroke"
              style={{ '--trace-delay': '40ms' }}
            />
            <circle cx="18" cy="26" r="3.5" fill={PAPER_BLUE} className="cc-yr-ink-point" style={{ '--point-delay': '0ms' }} />
            <circle cx="114" cy="24" r="3.5" fill={PAPER_BLUE} className="cc-yr-ink-point" style={{ '--point-delay': '340ms' }} />
            <circle cx="208" cy="22" r="3.5" fill={CINNABAR} className="cc-yr-ink-point" style={{ '--point-delay': '680ms' }} />
          </svg>
        );
      default:
        return (
          <svg viewBox="0 0 224 44" className="cc-yr-atlas-mini-svg" aria-hidden="true">
            <line x1="22" y1="24" x2="202" y2="24" stroke={INK_MUTED} strokeWidth="0.9" />
            <path
              d="M22,24 L202,24"
              pathLength="1"
              fill="none"
              stroke={CINNABAR}
              strokeWidth="1.7"
              className="cc-yr-live-stroke"
            />
            <circle cx="22" cy="24" r="4" fill={PAPER_BLUE} className="cc-yr-ink-point" style={{ '--point-delay': '0ms' }} />
            <circle cx="202" cy="24" r="4" fill={CINNABAR} className="cc-yr-ink-point" style={{ '--point-delay': '520ms' }} />
          </svg>
        );
    }
  };

  const tiles = atlasModel.tiles;
  const half = Math.ceil(tiles.length / 2);
  const leftTiles = tiles.slice(0, half);
  const rightTiles = tiles.slice(half);
  const tau = Math.PI * 2;

  const activateTileReading = (event, pitch) => {
    if (previewExport) return;
    const target = event.currentTarget;
    if (atlasRootRef.current) {
      atlasRootRef.current.querySelectorAll('.is-reading').forEach((node) => {
        if (node !== target) node.classList.remove('is-reading');
      });
    }
    target?.classList.add('is-reading');
    onHoverDetail(pitch);
  };

  const clearTileReading = (event) => {
    event.currentTarget?.classList.remove('is-reading');
  };

  return (
    <figure ref={atlasRootRef} className={`cc-yr-sheet cc-yr-sheet--trifold cc-yr-sheet--atlas ${portrait ? 'is-portrait' : ''}`}>
      <div className="cc-yr-trifold-paper cc-yr-atlas-paper">
        <div className="cc-yr-trifold-creases" aria-hidden="true">
          <span className="is-fold-1" />
          <span className="is-fold-2" />
        </div>

        <header className="cc-yr-atlas-header">
          <span>CatsCo · {review.year} 年度全景</span>
        </header>

        <div className="cc-yr-atlas-grid">
          <div className="cc-yr-atlas-wing is-west">
            {leftTiles.map((tile, idx) => (
              <button
                key={tile.id}
                type="button"
                className="cc-yr-atlas-tile is-west"
                style={{ '--leaf-lag': `${220 + idx * 80}ms` }}
                data-atlas-jump={tile.target}
                disabled={previewExport}
                onMouseEnter={(e) => activateTileReading(e, idx)}
                onMouseLeave={clearTileReading}
                onFocus={(e) => activateTileReading(e, idx)}
                onBlur={clearTileReading}
                onClick={(e) => {
                  e.stopPropagation();
                  onJumpToAct(tile.target, e.currentTarget);
                }}
              >
                <div className="cc-yr-atlas-tile-art">{renderTileVisual(tile)}</div>
                <strong className="cc-yr-atlas-tile-val">{tile.title}</strong>
                <span className="cc-yr-atlas-tile-cap">{tile.caption}</span>
              </button>
            ))}
          </div>

          <div className="cc-yr-atlas-center">
            <button
              type="button"
              className="cc-yr-atlas-seal-btn"
              data-atlas-jump="poster"
              disabled={previewExport}
              aria-label="查看年度海报"
              onMouseEnter={(e) => activateTileReading(e, 5)}
              onMouseLeave={clearTileReading}
              onFocus={(e) => activateTileReading(e, 5)}
              onBlur={clearTileReading}
              onClick={(e) => {
                e.stopPropagation();
                onJumpToAct('poster', e.currentTarget);
              }}
            >
              <svg viewBox="-235 -235 470 470" className="cc-yr-atlas-seal-svg" aria-hidden="true">
                <defs>
                  <linearGradient id="yr-atlas-spectrum" x1="0" y1="0.8" x2="1" y2="0.2">
                    <stop offset="0%" style={{ stopColor: 'var(--yr-spec-1)' }} />
                    <stop offset="34%" style={{ stopColor: 'var(--yr-spec-2)' }} />
                    <stop offset="68%" style={{ stopColor: 'var(--yr-spec-4)' }} />
                    <stop offset="100%" style={{ stopColor: 'var(--yr-spec-5)' }} />
                  </linearGradient>
                </defs>
                {[106, 112, 184, 202].map((rad) => (
                  <circle key={rad} r={rad} fill="none" stroke={INK_MUTED} strokeWidth="0.65" opacity="0.38" />
                ))}
                <g fill="none" stroke="url(#yr-atlas-spectrum)" className="cc-yr-foil-weave cc-yr-ring-drift">
                  {strands.map((s) => (
                    <path key={s.key} d={s.d} strokeWidth={s.major ? 0.95 : 0.58} opacity={s.opacity} />
                  ))}
                  {orbitStrands.map((s, oIdx) => (
                    <path
                      key={`atlas-ambient-${s.key}`}
                      d={s.d}
                      pathLength="1"
                      stroke={oIdx % 2 === 0 ? CINNABAR : PAPER_BLUE}
                      strokeWidth="1.25"
                      className="cc-yr-orbit-stroke"
                      style={{ '--orbit-delay': `${720 + oIdx * 960}ms` }}
                    />
                  ))}
                  {orbitStrands.map((s, oIdx) => (
                    <path
                      key={`atlas-orbit-${s.key}`}
                      d={s.d}
                      pathLength="1"
                      stroke={oIdx < 2 ? CINNABAR : PAPER_BLUE}
                      strokeWidth="1.5"
                      className="cc-yr-live-stroke is-orbit"
                      style={{ '--trace-delay': `${oIdx * 140}ms` }}
                    />
                  ))}
                </g>
                {monthSeries.map((val, m) => {
                  const isTop = val > 0 && m + 1 === review.busiestMonth;
                  const labelA = ((m + 0.5) / 12) * tau;
                  return (
                    <g
                      key={m}
                      className="cc-yr-atlas-month-stamp"
                      style={{ '--stamp-delay': `${240 + m * 46}ms` }}
                    >
                      {Array.from({ length: 14 }, (_, k) => {
                        const q = (m + (k + 0.5) / 14) / 12;
                        const h = 3 + (15 * val) / peakVal;
                        return (
                          <line
                            key={k}
                            x1={(Math.sin(q * tau) * 185).toFixed(1)}
                            y1={(-Math.cos(q * tau) * 185).toFixed(1)}
                            x2={(Math.sin(q * tau) * (185 + h)).toFixed(1)}
                            y2={(-Math.cos(q * tau) * (185 + h)).toFixed(1)}
                            stroke={isTop ? CINNABAR : PAPER_BLUE}
                            strokeWidth="1.6"
                            opacity={val > 0 ? 0.88 : 0.22}
                          />
                        );
                      })}
                      <text
                        x={(Math.sin(labelA) * 216).toFixed(1)}
                        y={(-Math.cos(labelA) * 216 + 4).toFixed(1)}
                        textAnchor="middle"
                        className="cc-yr-atlas-month-num"
                        fill={isTop ? CINNABAR : INK_MUTED}
                      >
                        {String(m + 1).padStart(2, '0')}
                      </text>
                    </g>
                  );
                })}
              </svg>
              <div className="cc-yr-atlas-seal-core">
                <CatsCoFolioMark size={24} unfold />
                <strong className="cc-yr-atlas-hero">{totalTurns.toLocaleString('en-US')}</strong>
                <span className="cc-yr-atlas-unit">年度协作回合</span>
                <span className="cc-yr-atlas-archetype">{review.archetype.title}</span>
              </div>
            </button>
          </div>

          <div className="cc-yr-atlas-wing is-east">
            {rightTiles.map((tile, idx) => (
              <button
                key={tile.id}
                type="button"
                className="cc-yr-atlas-tile is-east"
                style={{ '--leaf-lag': `${260 + idx * 80}ms` }}
                data-atlas-jump={tile.target}
                disabled={previewExport}
                onMouseEnter={(e) => activateTileReading(e, idx + 3)}
                onMouseLeave={clearTileReading}
                onFocus={(e) => activateTileReading(e, idx + 3)}
                onBlur={clearTileReading}
                onClick={(e) => {
                  e.stopPropagation();
                  onJumpToAct(tile.target, e.currentTarget);
                }}
              >
                <div className="cc-yr-atlas-tile-art">{renderTileVisual(tile)}</div>
                <strong className="cc-yr-atlas-tile-val">{tile.title}</strong>
                <span className="cc-yr-atlas-tile-cap">{tile.caption}</span>
              </button>
            ))}
          </div>
        </div>

        <footer className="cc-yr-atlas-coda">
          {previewExport
            ? (review.hasDailyTurns
              ? (showDaily ? '逐日活跃分布 · 颜色越深代表当日协作越密集 · 脱敏分享视图' : '仅显示每周活跃天数 · 隐藏具体日期分布 · 脱敏分享视图')
              : '按各月已知活跃统计汇总 · 零私密标题 · 脱敏分享视图')
            : '写下时是寻常的一天，翻开时已是一年 · 点击任意版画章节可回翻细读'}
        </footer>
      </div>
    </figure>
  );
}

export default function YearReviewModal({
  year = DEFAULT_YEAR_REVIEW_YEAR,
  onClose,
  onStartTask,
  returnFocusRef,
}) {
  const [rawReview, setRawReview] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadNonce, setReloadNonce] = useState(0);
  const [privacyMode, setPrivacyMode] = useState('personal');
  const [activeAct, setActiveAct] = useState('cover');
  const [turnDirection, setTurnDirection] = useState('forward');
  const [selectedMonth, setSelectedMonth] = useState(0);
  const [selectedLane, setSelectedLane] = useState(0);
  const [fromAtlas, setFromAtlas] = useState(false);
  const [atlasPortrait, setAtlasPortrait] = useState(false);
  const [atlasPreviewExport, setAtlasPreviewExport] = useState(false);
  const [atlasShowDaily, setAtlasShowDaily] = useState(false);
  const [muted, setMuted] = useState(() => !prefersMotion());
  const [volume, setVolume] = useState(0.45);
  const [copied, setCopied] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [shareFeedback, setShareFeedback] = useState('');

  const dialogRef = useRef(null);
  const stageRef = useRef(null);
  const copyTimerRef = useRef(0);
  const atlasReturnRef = useRef(null);
  const pointerGestureRef = useRef(null);
  const soundRef = useRef(null);

  if (!soundRef.current) {
    soundRef.current = createLetterSoundEngine();
  }

  useDialogBehavior(dialogRef, { onClose, returnFocusRef, fullBackdrop: true });

  useEffect(() => {
    const engine = soundRef.current;
    const handleVisibility = () => {
      if (document.hidden) engine?.setVolume(0);
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      engine?.close();
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    api.getYearReview(year, { signal: controller.signal })
      .then((payload) => {
        if (controller.signal.aborted) return;
        setRawReview(payload);
        setLoading(false);
      })
      .catch((err) => {
        if (controller.signal.aborted || err?.name === 'AbortError') return;
        setError(err?.message || '年度来信暂时无法加载，请稍后重试。');
        setLoading(false);
      });
    return () => controller.abort();
  }, [year, reloadNonce]);

  const review = useMemo(() => (rawReview ? normalizeYearReview(rawReview) : null), [rawReview]);
  const acts = useMemo(() => buildYearReviewActs(review), [review]);

  useEffect(() => {
    if (!review) return;
    const fallbackMonth = review.busiestMonth >= 1 && review.busiestMonth <= 12
      ? review.busiestMonth
      : (review.monthlyActiveDays.findIndex((d) => d > 0) + 1 || 1);
    setSelectedMonth(fallbackMonth);
    setSelectedLane(0);
    setActiveAct('cover');
    setFromAtlas(false);
    setAtlasPreviewExport(false);
    setAtlasShowDaily(false);
  }, [review]);

  const activeActIndex = Math.max(0, acts.findIndex((a) => a.id === activeAct));

  const goToAct = useCallback((nextId, { viaAtlas = false } = {}) => {
    setActiveAct((prevId) => {
      const prevIdx = acts.findIndex((a) => a.id === prevId);
      const nextIdx = acts.findIndex((a) => a.id === nextId);
      if (nextIdx >= 0 && prevIdx >= 0 && nextIdx !== prevIdx) {
        const step = nextIdx > prevIdx ? 1 : -1;
        setTurnDirection(step > 0 ? 'forward' : 'backward');
        if (!muted) {
          const beats = nextId === 'chain' && review?.journey?.length
            ? review.journey.map((_, idx) => 0.36 + idx * 0.52)
            : undefined;
          soundRef.current?.playTurn(step, volume, nextId, beats);
        }
      }
      return nextId;
    });
    if (nextId === 'atlas') {
      setFromAtlas(false);
    } else if (viaAtlas) {
      setFromAtlas(true);
    }
    if (nextId !== 'atlas') {
      setAtlasPreviewExport(false);
    }
  }, [acts, muted, review, volume]);

  // Reset scroll and keep keyboard focus inside visible non-inert controls across chapter turns.
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (dialog.scrollTop !== 0) {
      dialog.scrollTop = 0;
    }
    if (stageRef.current && stageRef.current.scrollTop !== 0) {
      stageRef.current.scrollTop = 0;
    }

    if (activeAct === 'atlas' && atlasReturnRef.current && dialog.contains(atlasReturnRef.current)) {
      const target = atlasReturnRef.current;
      atlasReturnRef.current = null;
      if (!target.disabled && isElementVisibleInContainer(dialog, target)) {
        target.focus({ preventScroll: true });
        return;
      }
    }

    const activeEl = document.activeElement;
    if (!activeEl || activeEl === dialog) return;

    const outsideDialog = !dialog.contains(activeEl);
    const insideInertSpread = Boolean(activeEl.closest('[inert]'));
    const becameDisabled = Boolean(activeEl.matches(':disabled'));
    const scrolledOutOfDialog = !outsideDialog && !isElementVisibleInContainer(dialog, activeEl);

    if (outsideDialog || insideInertSpread || becameDisabled || scrolledOutOfDialog) {
      const targetTab = dialog.querySelector(`button[data-yr-tab="${activeAct}"]`);
      const fallback = (targetTab && isElementVisibleInContainer(dialog, targetTab) ? targetTab : null)
        || dialog.querySelector('#year-review-dialog-title')
        || dialog;
      fallback.focus({ preventScroll: true });
    }
  }, [activeAct]);

  const handleStageKeyDown = useCallback((event) => {
    if (!review || review.mode !== 'full' || acts.length <= 1) return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const tag = event.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      if (activeActIndex < acts.length - 1) {
        goToAct(acts[activeActIndex + 1].id);
      }
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      if (activeActIndex > 0) {
        goToAct(acts[activeActIndex - 1].id);
      }
    } else if (event.key === ' ' && tag !== 'BUTTON' && tag !== 'A') {
      event.preventDefault();
      if (activeActIndex < acts.length - 1) {
        goToAct(acts[activeActIndex + 1].id);
      }
    }
  }, [activeActIndex, acts, goToAct, review]);

  const handleStagePointerDown = (event) => {
    if (!review || review.mode !== 'full' || !event.isPrimary || event.button !== 0) return;
    if (event.target.closest('button, a, input, label, canvas, table')) return;
    const scroller = event.target.closest('.cc-yr-chain-track-scroll');
    if (scroller && scroller.scrollWidth > scroller.clientWidth + 2) return;
    pointerGestureRef.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      act: activeAct,
    };
  };

  const handleStagePointerUp = (event) => {
    const g = pointerGestureRef.current;
    pointerGestureRef.current = null;
    if (!g || g.id !== event.pointerId || g.act !== activeAct) return;
    if (event.target.closest('button, a, input, label, canvas, table')) return;
    const scroller = event.target.closest('.cc-yr-chain-track-scroll');
    if (scroller && scroller.scrollWidth > scroller.clientWidth + 2) return;
    const dx = event.clientX - g.x;
    const dy = event.clientY - g.y;
    if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      if (dx < 0 && activeActIndex < acts.length - 1) {
        goToAct(acts[activeActIndex + 1].id);
      } else if (dx > 0 && activeActIndex > 0) {
        goToAct(acts[activeActIndex - 1].id);
      }
      return;
    }
    if (Math.hypot(dx, dy) < 10 && stageRef.current && !event.target.closest('.cc-yr-sheet, .cc-yr-envelope-wrap')) {
      const rect = stageRef.current.getBoundingClientRect();
      if (rect.width > 0) {
        const relX = (event.clientX - rect.left) / rect.width;
        if (relX < 0.24 && activeActIndex > 0) {
          goToAct(acts[activeActIndex - 1].id);
        } else if (relX > 0.76 && activeActIndex < acts.length - 1) {
          goToAct(acts[activeActIndex + 1].id);
        }
      }
    }
  };

  const playDetailNote = useCallback((pitchIdx) => {
    if (!muted) {
      soundRef.current?.playDetail(pitchIdx, volume);
    }
  }, [muted, volume]);

  const handleToggleMute = () => {
    setMuted((prev) => {
      const next = !prev;
      soundRef.current?.setVolume(next ? 0 : volume);
      if (!next) {
        soundRef.current?.playDetail(0, volume, { unlock: true });
      }
      return next;
    });
  };

  const handleVolumeChange = (event) => {
    const next = Math.max(0, Math.min(1, Number(event.target.value) || 0));
    setVolume(next);
    if (muted && next > 0) setMuted(false);
    soundRef.current?.setVolume(next);
  };

  const handleCopyShare = async () => {
    if (!review) return;
    const summaryText = buildShareSummaryText(review);
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('clipboard unavailable');
      }
      await navigator.clipboard.writeText(summaryText);
      setCopied(true);
      setShareFeedback('已复制脱敏摘要，可直接粘贴分享。');
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 2400);
    } catch {
      setShareFeedback('当前环境不支持剪贴板写入，请点击「保存分享长图」导出脱敏图片分享。');
    }
  };

  const downloadBlob = (blob, filename) => {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const handleExportPoster = async () => {
    if (!review || exporting) return;
    setExporting(true);
    setShareFeedback('');
    try {
      const blob = await renderYearReviewPosterBlob(review);
      downloadBlob(blob, `catsco-${review.year}-letter-poster.png`);
      setShareFeedback('已导出 2× 脱敏年度版画海报。');
    } catch (err) {
      setShareFeedback(err?.message || '导出海报失败，请稍后重试。');
    } finally {
      setExporting(false);
    }
  };

  const handleExportAtlas = async () => {
    if (!review || exporting) return;
    setExporting(true);
    setShareFeedback('');
    try {
      const blob = await renderYearReviewAtlasBlob(review, {
        portrait: atlasPortrait,
        showDaily: atlasShowDaily,
      });
      downloadBlob(blob, `catsco-${review.year}-year-map.png`);
      setShareFeedback('已导出 2× 脱敏年度全景年图。');
    } catch (err) {
      setShareFeedback(err?.message || '导出年图失败，请稍后重试。');
    } finally {
      setExporting(false);
    }
  };

  const handleStartFirstTask = () => {
    onClose?.();
    onStartTask?.();
  };

  const isRedacted = privacyMode === 'redacted';
  const currentActObj = acts[activeActIndex] || acts[0];

  const renderSheet = (actId, isActive) => {
    if (!review) return null;
    switch (actId) {
      case 'cover':
        return (
          <CoverEnvelopeSheet
            review={review}
            active={isActive}
            onOpenLetter={() => acts[1] && goToAct(acts[1].id)}
            onStartTask={onStartTask ? handleStartFirstTask : undefined}
          />
        );
      case 'days':
        return <DaysStationerySheet review={review} active={isActive} />;
      case 'ring':
        return <DailyRingSheet review={review} />;
      case 'rhythm':
        return (
          <MonthlyAlmanacTrifold
            review={review}
            selectedMonth={selectedMonth || 1}
            onSelectMonth={(m) => {
              setSelectedMonth(m);
              playDetailNote(m - 1);
            }}
          />
        );
      case 'execution':
        return (
          <ExecutionRibbonsTrifold
            review={review}
            selectedLane={selectedLane}
            active={isActive}
            onSelectLane={(idx) => {
              setSelectedLane(idx);
              playDetailNote(idx);
            }}
          />
        );
      case 'archive':
        return <ArchiveManuscriptSheet review={review} isRedacted={isRedacted} />;
      case 'revisit':
        return <RevisitDialSheet review={review} isRedacted={isRedacted} />;
      case 'chain':
        return <CrossMonthChainTrifold review={review} isRedacted={isRedacted} />;
      case 'poster':
        return (
          <PosterPrintSheet
            review={review}
            onCopySummary={handleCopyShare}
            onExportPoster={handleExportPoster}
            copied={copied}
            exporting={exporting}
          />
        );
      case 'atlas':
        return (
          <AtlasMapTrifold
            review={review}
            acts={acts}
            portrait={atlasPortrait}
            previewExport={atlasPreviewExport}
            showDaily={atlasShowDaily}
            onHoverDetail={playDetailNote}
            onJumpToAct={(targetAct, triggerEl) => {
              atlasReturnRef.current = triggerEl || null;
              goToAct(targetAct, { viaAtlas: true });
            }}
          />
        );
      default:
        return null;
    }
  };

  return (
    <div
      className={`cc-yr-overlay ${isRedacted ? 'is-redacted' : ''}`}
      data-privacy-mode={privacyMode}
    >
      <div
        id="year-review-dialog"
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="year-review-dialog-title"
        tabIndex={-1}
        className="cc-yr-dialog"
        data-active-act={review ? activeAct : undefined}
        data-turn-dir={turnDirection}
        onKeyDown={handleStageKeyDown}
      >
        {/* Quiet Desk Header */}
        <header className="cc-yr-header">
          <div className="cc-yr-header-titles">
            <h2 id="year-review-dialog-title" tabIndex={-1} className="cc-dialog-reading-focus cc-yr-title">
              <CatsCoFolioMark size={20} />
              <span>{year} 年度来信</span>
            </h2>
          </div>

          {!loading && !error && review && review.mode === 'full' && acts.length > 1 && (
            <nav className="cc-yr-chapter-nav" aria-label="来信章节">
              {acts.map((act, idx) => {
                const isCurrent = act.id === activeAct;
                return (
                  <button
                    key={act.id}
                    type="button"
                    data-yr-tab={act.id}
                    aria-current={isCurrent ? 'step' : undefined}
                    aria-label={`${idx + 1}. ${act.label}`}
                    title={act.label}
                    className={`cc-yr-chapter-tab ${isCurrent ? 'is-active' : ''} ${idx < activeActIndex ? 'is-read' : ''}`}
                    onClick={() => goToAct(act.id)}
                  >
                    <span className="cc-yr-tab-dot" aria-hidden="true" />
                    <span className="cc-yr-tab-text">{act.label}</span>
                  </button>
                );
              })}
            </nav>
          )}

          <div className="cc-yr-header-controls">
            {review && review.mode === 'full' && (
              <div className="cc-yr-privacy-switch" role="group" aria-label="视图隐私模式">
                <button
                  type="button"
                  data-privacy-mode="personal"
                  className={`cc-yr-privacy-btn ${!isRedacted ? 'is-active' : ''}`}
                  aria-pressed={!isRedacted}
                  onClick={() => setPrivacyMode('personal')}
                >
                  <Eye size={13} strokeWidth={1.8} aria-hidden="true" />
                  <span>本人完整版</span>
                </button>
                <button
                  type="button"
                  data-privacy-mode="redacted"
                  className={`cc-yr-privacy-btn ${isRedacted ? 'is-active' : ''}`}
                  aria-pressed={isRedacted}
                  onClick={() => setPrivacyMode('redacted')}
                >
                  <EyeOff size={13} strokeWidth={1.8} aria-hidden="true" />
                  <span>脱敏分享版</span>
                </button>
              </div>
            )}

            {review && review.mode === 'full' && (
              <div className="cc-yr-audio">
                {!muted && (
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.02"
                    value={volume}
                    aria-label="来信音量"
                    className="cc-yr-volume-slider"
                    onChange={handleVolumeChange}
                  />
                )}
                <button
                  type="button"
                  className="cc-yr-icon-btn"
                  data-action="toggle-letter-sound"
                  aria-label="来信声音"
                  aria-pressed={!muted}
                  onClick={handleToggleMute}
                >
                  {muted ? <VolumeX size={16} strokeWidth={1.8} /> : <Volume2 size={16} strokeWidth={1.8} />}
                </button>
              </div>
            )}

            <button
              type="button"
              className="cc-yr-close"
              aria-label="关闭年度来信"
              onClick={onClose}
            >
              <X size={18} strokeWidth={1.8} aria-hidden="true" />
            </button>
          </div>
        </header>

        {/* Full-Desk Stationery Stage */}
        <div
          ref={stageRef}
          className="cc-yr-body"
          onPointerDown={handleStagePointerDown}
          onPointerUp={handleStagePointerUp}
        >
          {loading && (
            <div className="cc-yr-loading" role="status" aria-live="polite">
              <CatsCoFolioMark size={38} className="is-breathing" />
              <p>正在翻阅你的 {year} 年工作记忆…</p>
            </div>
          )}

          {!loading && error && (
            <div className="cc-yr-error" role="alert">
              <p className="cc-yr-error-text">{error}</p>
              <button
                type="button"
                className="cc-yr-btn cc-yr-btn-primary"
                data-action="retry-year-review"
                onClick={() => setReloadNonce((n) => n + 1)}
              >
                <RotateCcw size={15} strokeWidth={1.8} aria-hidden="true" />
                <span>重新展信</span>
              </button>
            </div>
          )}

          {!loading && !error && review && (
            <div className="cc-yr-deck-viewport">
              {acts.map((act, index) => {
                const isActive = act.id === activeAct;
                const posClass = isActive
                  ? 'is-active'
                  : (index < activeActIndex ? 'is-before' : 'is-after');
                return (
                  <article
                    key={act.id}
                    data-yr-spread={act.id}
                    aria-label={act.label}
                    aria-hidden={!isActive}
                    inert={!isActive ? '' : undefined}
                    className={`cc-yr-spread ${posClass}`}
                  >
                    {renderSheet(act.id, isActive)}
                  </article>
                );
              })}
            </div>
          )}
        </div>

        {/* Quiet Sheet-Aligned Desk Footer */}
        {!loading && !error && review && (
          <footer className="cc-yr-footer">
            <div className="cc-yr-footer-left">
              {review.mode === 'full' && acts.length > 1 && (
                <div
                  className="cc-yr-reading-progress"
                  role="progressbar"
                  aria-label="来信阅读进度"
                  aria-valuemin={1}
                  aria-valuemax={acts.length}
                  aria-valuenow={activeActIndex + 1}
                  aria-valuetext={`${currentActObj?.label || ''} · ${activeActIndex + 1} / ${acts.length}`}
                >
                  <span className="cc-yr-progress-chapter">{currentActObj?.label}</span>
                  <span className="cc-yr-page-indicator">{activeActIndex + 1} / {acts.length}</span>
                </div>
              )}
              {shareFeedback && (
                <div className="cc-yr-footer-status" role="status" aria-live="polite">
                  <span>{shareFeedback}</span>
                </div>
              )}
            </div>

            <div className="cc-yr-footer-actions">
              {review.mode === 'full' && acts.length > 1 && (
                <>
                  <button
                    type="button"
                    className="cc-yr-btn cc-yr-btn-ghost"
                    data-action="prev-year-review-act"
                    disabled={activeActIndex <= 0}
                    aria-label="上一页"
                    onClick={() => activeActIndex > 0 && goToAct(acts[activeActIndex - 1].id)}
                  >
                    <ChevronLeft size={16} strokeWidth={1.9} aria-hidden="true" />
                    <span>上一页</span>
                  </button>

                  {fromAtlas && activeAct !== 'atlas' && (
                    <button
                      type="button"
                      className="cc-yr-btn cc-yr-btn-secondary"
                      data-action="back-to-atlas"
                      onClick={() => goToAct('atlas')}
                    >
                      <Compass size={14} strokeWidth={1.8} aria-hidden="true" />
                      <span>回到年图</span>
                    </button>
                  )}

                  {activeAct === 'atlas' && (
                    <>
                      {atlasPreviewExport ? (
                        <>
                          <button
                            type="button"
                            className="cc-yr-btn cc-yr-btn-ghost"
                            data-action="cancel-atlas-export"
                            onClick={() => {
                              setAtlasPreviewExport(false);
                              setAtlasShowDaily(false);
                            }}
                          >
                            <ArrowLeft size={14} strokeWidth={1.8} aria-hidden="true" />
                            <span>返回浏览</span>
                          </button>
                          {review.hasDailyTurns && (
                            <button
                              type="button"
                              className="cc-yr-btn cc-yr-btn-ghost"
                              data-action="toggle-atlas-daily"
                              aria-pressed={atlasShowDaily}
                              onClick={() => {
                                setAtlasShowDaily((v) => !v);
                                playDetailNote(2);
                              }}
                            >
                              <Calendar size={14} strokeWidth={1.8} aria-hidden="true" />
                              <span>显示逐日分布</span>
                            </button>
                          )}
                        </>
                      ) : (
                        <button
                          type="button"
                          className="cc-yr-btn cc-yr-btn-ghost"
                          data-action="replay-letter"
                          aria-label="从头重读来信"
                          onClick={() => goToAct('cover')}
                        >
                          <RotateCcw size={14} strokeWidth={1.8} aria-hidden="true" />
                          <span>重读</span>
                        </button>
                      )}

                      <button
                        type="button"
                        className="cc-yr-btn cc-yr-btn-ghost"
                        data-action="toggle-atlas-orientation"
                        onClick={() => {
                          setAtlasPortrait((p) => !p);
                          playDetailNote(4);
                        }}
                      >
                        {atlasPortrait
                          ? <RectangleHorizontal size={14} strokeWidth={1.8} aria-hidden="true" />
                          : <RectangleVertical size={14} strokeWidth={1.8} aria-hidden="true" />}
                        <span>{atlasPortrait ? '切换横版' : '切换竖版'}</span>
                      </button>

                      {atlasPreviewExport ? (
                        <button
                          type="button"
                          className="cc-yr-btn cc-yr-btn-primary"
                          data-action="export-atlas-png"
                          disabled={exporting}
                          onClick={handleExportAtlas}
                        >
                          <Download size={14} strokeWidth={1.8} aria-hidden="true" />
                          <span>{exporting ? '正在生成…' : '保存年图'}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="cc-yr-btn cc-yr-btn-secondary"
                          data-action="toggle-atlas-export"
                          onClick={() => setAtlasPreviewExport(true)}
                        >
                          <Download size={14} strokeWidth={1.8} aria-hidden="true" />
                          <span>导出年图</span>
                        </button>
                      )}
                    </>
                  )}

                  <button
                    type="button"
                    className="cc-yr-btn cc-yr-btn-ghost"
                    data-action="copy-share-summary"
                    onClick={handleCopyShare}
                  >
                    {copied ? <Check size={14} strokeWidth={1.9} aria-hidden="true" /> : <Copy size={14} strokeWidth={1.8} aria-hidden="true" />}
                    <span>{copied ? '已复制' : '复制摘要'}</span>
                  </button>

                  <button
                    type="button"
                    className="cc-yr-btn cc-yr-btn-ghost"
                    data-action="export-share-poster"
                    disabled={exporting}
                    onClick={handleExportPoster}
                  >
                    <Download size={14} strokeWidth={1.8} aria-hidden="true" />
                    <span>保存长图</span>
                  </button>

                  <button
                    type="button"
                    className="cc-yr-btn cc-yr-btn-ghost"
                    data-action="next-year-review-act"
                    disabled={activeActIndex >= acts.length - 1}
                    aria-label={activeAct === 'cover' ? '拆信' : '下一页'}
                    onClick={() => activeActIndex < acts.length - 1 && goToAct(acts[activeActIndex + 1].id)}
                  >
                    <span>{activeAct === 'cover' ? '拆信' : '下一页'}</span>
                    <ChevronRight size={16} strokeWidth={1.9} aria-hidden="true" />
                  </button>
                </>
              )}

              {review.mode !== 'full' && (
                <>
                  <button
                    type="button"
                    className="cc-yr-btn cc-yr-btn-secondary"
                    data-action="copy-share-summary"
                    onClick={handleCopyShare}
                  >
                    {copied ? <Check size={14} strokeWidth={1.9} aria-hidden="true" /> : <Copy size={14} strokeWidth={1.8} aria-hidden="true" />}
                    <span>{copied ? '已复制' : '复制分享摘要'}</span>
                  </button>
                  <button
                    type="button"
                    className="cc-yr-btn cc-yr-btn-primary"
                    data-action="export-share-poster"
                    disabled={exporting}
                    onClick={handleExportPoster}
                  >
                    <Download size={14} strokeWidth={1.8} aria-hidden="true" />
                    <span>保存分享长图</span>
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
