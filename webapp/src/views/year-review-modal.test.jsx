import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

vi.mock('../api', () => ({
  api: {
    getYearReview: vi.fn(),
  },
  resolveMediaURL: (url) => url || '',
}));

import { api } from '../api';
import YearReviewModal from './year-review-modal';
import YearReviewInvitation from '../widgets/year-review-invitation';
import {
  DEFAULT_YEAR_REVIEW_YEAR,
  YEAR_REVIEW_AVAILABLE,
  buildActivityHeatmapMatrix,
  buildShareSummaryText,
  buildYearReviewActs,
  drawYearReviewAtlasOnCanvas,
  drawYearReviewPosterOnCanvas,
  isYearReviewAvailable,
  monthOffsetInYear,
  normalizeYearReview,
  resolveYearReviewEntry,
  resolveYearReviewPosterPalette,
  stripYearReviewOpenParam,
  yearReviewBannerStorageKey,
} from '../utils/year-review';
import { shouldDeferWorkspaceOnboarding } from './tinode-web';

function buildFixtureDailyTurns(year, monthlyDays, monthlyTurns) {
  const out = Array(365).fill(0);
  for (let m = 0; m < 12; m += 1) {
    const days = monthlyDays[m] || 0;
    const turns = monthlyTurns[m] || 0;
    if (days <= 0 || turns <= 0) continue;
    const offset = monthOffsetInYear(year, m);
    const base = Math.max(1, Math.floor(turns / days));
    let rem = Math.max(0, turns - base * days);
    for (let k = 0; k < days; k += 1) {
      const add = rem > 0 ? 1 : 0;
      if (rem > 0) rem -= 1;
      out[offset + 2 + k] = base + add;
    }
  }
  return out;
}

const fullFixture = {
  year: 2026,
  mode: 'full',
  generated_at: '2026-12-24T12:00:00Z',
  display_name: '陈默',
  avatar_url: '/uploads/chen.png',
  joined_at: '2026-02-20',
  companion_days: 308,
  active_days: 96,
  longest_streak_days: 14,
  first_active_date: '2026-02-20',
  last_active_date: '2026-12-24',
  streak_start_date: '2026-11-03',
  streak_end_date: '2026-11-16',
  late_night_days: 7,
  user_messages: 428,
  partner_replies: 512,
  private_tasks_count: 39,
  collaborative_groups: 3,
  peak_window: '午后 12:00–18:00',
  busiest_month: 11,
  monthly_active_days: [0, 4, 9, 8, 10, 7, 11, 9, 8, 10, 14, 6],
  monthly_turns: [0, 22, 65, 58, 74, 49, 92, 81, 70, 96, 185, 148],
  daily_turns: buildFixtureDailyTurns(
    2026,
    [0, 4, 9, 8, 10, 7, 11, 9, 8, 10, 14, 6],
    [0, 22, 65, 58, 74, 49, 92, 81, 70, 96, 185, 148],
  ),
  connected_channels: ['微信', '飞书'],
  top_partner: {
    uid: 42,
    display_name: '小八',
    avatar_url: '/uploads/xiaoba.png',
    role: 'general',
    turns: 460,
    is_owned: true,
  },
  archetype: {
    id: 'cross_device_commander',
    title: '跨端调度指挥官',
    summary: '让工作在最合适的授权电脑间无缝流转，不再被单一屏幕束缚。',
  },
  partner_note: '这一年你与 小八 并肩工作了 96 天，跨越 3 个授权环境完成了 318 次工具执行。',
  chapters: ['rhythm', 'execution', 'deliverables', 'memory'],
  execution: {
    total_tool_calls: 318,
    file_actions: 164,
    command_actions: 86,
    delegation_actions: 28,
    memory_actions: 24,
    surface_actions: 16,
    other_actions: 0,
    remote_target_calls: 47,
    authorized_devices: 3,
  },
  deliverables: {
    files_count: 34,
    images_count: 19,
    voice_count: 8,
    office_revisions: 12,
    annotated_reviews: 9,
    artifact_tags_count: 5,
    projects_count: 2,
    project_names: ['Q4 财报自动化', '跨端构建流水线'],
    task_highlights: ['修复生产迁移锁超时', '整理周会纪要 PPT'],
  },
  memory: {
    wiki_count: 6,
    wiki_titles: ['PostgreSQL 发布门禁规范'],
  },
  evolution: {
    owned_bots_count: 0,
    skill_evolutions: 0,
    skill_publications: 0,
  },
};

const starterFixture = {
  year: 2026,
  mode: 'starter',
  generated_at: '2026-12-24T12:00:00Z',
  display_name: '林新',
  joined_at: '2026-12-20',
  companion_days: 5,
  active_days: 1,
  longest_streak_days: 1,
  late_night_days: 0,
  user_messages: 1,
  partner_replies: 1,
  private_tasks_count: 1,
  collaborative_groups: 0,
  monthly_active_days: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1],
  monthly_turns: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2],
  top_partner: {
    uid: 101,
    display_name: '小八',
    role: 'general',
    turns: 1,
    is_owned: true,
  },
  archetype: {
    id: 'new_partner',
    title: '初见工作搭档',
    summary: '工作席位已就绪，随时准备接手第一项真实任务。',
  },
  partner_note: '林新，认识的第 5 天。小八已经在工作台待命。',
  chapters: [],
  execution: {},
  deliverables: {},
  memory: {},
  evolution: {},
};

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

describe('YearReviewModal', () => {
  let container;
  let root;
  let opener;

  beforeEach(() => {
    global.IS_REACT_ACT_ENVIRONMENT = true;
    opener = document.createElement('button');
    opener.textContent = '打开总结';
    document.body.appendChild(opener);
    opener.focus();

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    api.getYearReview.mockReset();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    opener.remove();
    vi.restoreAllMocks();
  });

  it('recovers from an API error when the user clicks retry', async () => {
    api.getYearReview
      .mockRejectedValueOnce(new Error('网络暂时不可用'))
      .mockResolvedValueOnce(fullFixture);

    await act(async () => {
      root.render(<YearReviewModal onClose={vi.fn()} returnFocusRef={{ current: opener }} />);
    });
    await flush();

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('网络暂时不可用');

    const retry = container.querySelector('button[data-action="retry-year-review"]');
    expect(retry).toBeTruthy();
    await act(async () => retry.click());
    await flush();

    expect(api.getYearReview).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('跨端调度指挥官');
  });

  it('renders starter mode for new accounts without empty zero-filled chapters and triggers task start', async () => {
    api.getYearReview.mockResolvedValueOnce(starterFixture);
    const onClose = vi.fn();
    const onStartTask = vi.fn();

    await act(async () => {
      root.render(
        <YearReviewModal
          onClose={onClose}
          onStartTask={onStartTask}
          returnFocusRef={{ current: opener }}
        />,
      );
    });
    await flush();

    expect(container.textContent).toContain('初见工作搭档');
    expect(container.textContent).toContain('5');
    expect(container.querySelector('[data-chapter="execution"]')).toBeNull();
    expect(container.querySelector('[data-chapter="deliverables"]')).toBeNull();

    const startBtn = container.querySelector('button[data-action="start-first-task"]');
    expect(startBtn).toBeTruthy();
    await act(async () => startBtn.click());
    expect(onStartTask).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('renders adaptive chapters, redacts private titles in share view, and copies privacy-safe text', async () => {
    api.getYearReview.mockResolvedValueOnce(fullFixture);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const onClose = vi.fn();
    await act(async () => {
      root.render(<YearReviewModal onClose={onClose} returnFocusRef={{ current: opener }} />);
    });
    await flush();

    // Personal view includes real owned titles and omits absent chapters (evolution is omitted).
    expect(container.textContent).toContain('Q4 财报自动化');
    expect(container.textContent).toContain('修复生产迁移锁超时');
    expect(container.textContent).toContain('PostgreSQL 发布门禁规范');
    expect(container.querySelector('[data-chapter="execution"]')).toBeTruthy();
    expect(container.querySelector('[data-chapter="deliverables"]')).toBeTruthy();
    expect(container.querySelector('[data-chapter="memory"]')).toBeTruthy();
    expect(container.querySelector('[data-chapter="evolution"]')).toBeNull();

    // Switch to redacted share view: every private title disappears from DOM immediately.
    const redactedTab = container.querySelector('button[data-privacy-mode="redacted"]');
    expect(redactedTab).toBeTruthy();
    await act(async () => redactedTab.click());

    expect(container.textContent).not.toContain('Q4 财报自动化');
    expect(container.textContent).not.toContain('修复生产迁移锁超时');
    expect(container.textContent).not.toContain('PostgreSQL 发布门禁规范');
    expect(container.textContent).toContain('已隐去 5 项私密项目、任务与记忆标题');

    // Copy share summary never leaks private project/task/wiki titles.
    const copyBtn = container.querySelector('.cc-yr-footer button[data-action="copy-share-summary"]');
    await act(async () => copyBtn.click());
    await flush();

    expect(writeText).toHaveBeenCalledTimes(1);
    const copied = writeText.mock.calls[0][0];
    expect(copied).toContain('跨端调度指挥官');
    expect(copied).toContain('96');
    expect(copied).toContain('318');
    expect(copied).not.toContain('Q4 财报自动化');
    expect(copied).not.toContain('修复生产迁移锁超时');
    expect(copied).not.toContain('PostgreSQL 发布门禁规范');

    // Escape closes and returns focus to opener.
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('defaults the current campaign gate to offline across invitation and entry resolution', async () => {
    const onOpen = vi.fn();
    expect(YEAR_REVIEW_AVAILABLE).toBe(false);
    expect(isYearReviewAvailable()).toBe(false);
    expect(resolveYearReviewEntry({ requestedOpen: 'year-review' })).toEqual({
      enabled: false,
      openFromDeepLink: false,
      deferOnboarding: false,
      shouldStripStaleDeepLink: true,
    });

    await act(async () => {
      root.render(<YearReviewInvitation userId="42" onOpen={onOpen} />);
    });
    expect(container.querySelector('.cc-yr-empty-banner')).toBeNull();
  });

  it('disables triggers when available is false and preserves reusable opt-in behavior when available is true', async () => {
    window.localStorage.clear();
    const onOpen = vi.fn();

    const retiredDeepLink = resolveYearReviewEntry({ available: false, requestedOpen: 'year-review' });
    expect(retiredDeepLink).toEqual({
      enabled: false,
      openFromDeepLink: false,
      deferOnboarding: false,
      shouldStripStaleDeepLink: true,
    });
    expect(shouldDeferWorkspaceOnboarding({ yearReviewLinkPending: retiredDeepLink.deferOnboarding })).toBe(false);

    await act(async () => {
      root.render(<YearReviewInvitation userId="42" available={false} onOpen={onOpen} />);
    });
    expect(container.querySelector('.cc-yr-empty-banner')).toBeNull();

    // Opt-in active state preserved for future annual campaigns:
    const activeDeepLink = resolveYearReviewEntry({ available: true, requestedOpen: 'year-review' });
    expect(activeDeepLink).toEqual({
      enabled: true,
      openFromDeepLink: true,
      deferOnboarding: true,
      shouldStripStaleDeepLink: false,
    });
    expect(resolveYearReviewEntry({ available: true, isTide: true, requestedOpen: 'year-review' }).enabled).toBe(false);
    expect(shouldDeferWorkspaceOnboarding({ yearReviewLinkPending: activeDeepLink.deferOnboarding })).toBe(true);

    await act(async () => {
      root.render(<YearReviewInvitation userId="42" available onOpen={onOpen} />);
    });

    const openBtn = container.querySelector('button[data-action="open-year-review"]');
    expect(openBtn).toBeTruthy();
    expect(container.textContent).toContain(`${DEFAULT_YEAR_REVIEW_YEAR} 年度来信`);
    await act(async () => openBtn.click());
    expect(onOpen).toHaveBeenCalledTimes(1);

    const dismissBtn = container.querySelector('button[data-action="dismiss-year-review-banner"]');
    expect(dismissBtn).toBeTruthy();
    await act(async () => dismissBtn.click());
    expect(container.querySelector('.cc-yr-empty-banner')).toBeNull();

    // Remounting for the same user stays dismissed; another user still sees it when campaign is active.
    await act(async () => {
      root.render(<YearReviewInvitation userId="42" available onOpen={onOpen} />);
    });
    expect(container.querySelector('.cc-yr-empty-banner')).toBeNull();

    await act(async () => {
      root.render(<YearReviewInvitation userId="43" available onOpen={onOpen} />);
    });
    expect(container.querySelector('.cc-yr-empty-banner')).toBeTruthy();
  });

  it('isolates banner dismissal keys per campaign year so dismissing 2026 does not silence 2027', async () => {
    window.localStorage.clear();
    const onOpen = vi.fn();

    await act(async () => {
      root.render(<YearReviewInvitation userId="42" year={2026} available onOpen={onOpen} />);
    });
    expect(container.querySelector('.cc-yr-empty-banner')).toBeTruthy();
    await act(async () => {
      container.querySelector('button[data-action="dismiss-year-review-banner"]').click();
    });
    expect(window.localStorage.getItem('cc_year_review_2026_banner_dismissed:42')).toBe('dismissed');
    expect(container.querySelector('.cc-yr-empty-banner')).toBeNull();

    await act(async () => {
      root.render(<YearReviewInvitation userId="42" year={2027} available onOpen={onOpen} />);
    });
    expect(container.querySelector('.cc-yr-empty-banner')).toBeTruthy();
    expect(container.textContent).toContain('2027 年度来信');
    await act(async () => {
      container.querySelector('button[data-action="dismiss-year-review-banner"]').click();
    });
    expect(window.localStorage.getItem(yearReviewBannerStorageKey('42', 2027))).toBe('dismissed');
    expect(window.localStorage.getItem('cc_year_review_2026_banner_dismissed:42')).toBe('dismissed');
  });

  it('enforces strict boolean campaign gate and strips only open=year-review from duplicate open query params', async () => {
    const onOpen = vi.fn();
    expect(isYearReviewAvailable({ available: true })).toBe(true);
    expect(isYearReviewAvailable({ available: false })).toBe(false);
    expect(isYearReviewAvailable({ available: 'false' })).toBe(false);
    expect(isYearReviewAvailable({ available: '0' })).toBe(false);
    expect(isYearReviewAvailable({ available: 1 })).toBe(false);

    expect(resolveYearReviewEntry({ available: 'false', requestedOpen: 'year-review' })).toEqual({
      enabled: false,
      openFromDeepLink: false,
      deferOnboarding: false,
      shouldStripStaleDeepLink: true,
    });
    expect(resolveYearReviewEntry({ available: false, search: '?open=download&open=year-review&src=mail' })).toEqual({
      enabled: false,
      openFromDeepLink: false,
      deferOnboarding: false,
      shouldStripStaleDeepLink: true,
    });
    expect(stripYearReviewOpenParam('?open=year-review&open=download&src=mail')).toBe('?open=download&src=mail');
    expect(stripYearReviewOpenParam('?open=download&open=year-review&src=mail')).toBe('?open=download&src=mail');
    expect(stripYearReviewOpenParam('?open=year-review')).toBe('');

    await act(async () => {
      root.render(<YearReviewInvitation userId="44" available="false" onOpen={onOpen} />);
    });
    expect(container.querySelector('.cc-yr-empty-banner')).toBeNull();
  });

  it('activates full-viewport opaque curtain in redacted mode and directs clipboard failures to poster export instead of screenshots', async () => {
    api.getYearReview.mockResolvedValueOnce(fullFixture);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: vi.fn().mockRejectedValue(new Error('permission denied')),
      },
    });

    await act(async () => {
      root.render(<YearReviewModal onClose={vi.fn()} returnFocusRef={{ current: opener }} />);
    });
    await flush();

    const overlay = container.querySelector('.cc-yr-overlay');
    expect(overlay?.getAttribute('data-privacy-mode')).toBe('personal');
    expect(overlay?.classList.contains('is-redacted')).toBe(false);

    // Clipboard failure while still in personal mode must NEVER recommend taking a raw screenshot.
    const copyBtn = container.querySelector('.cc-yr-footer button[data-action="copy-share-summary"]');
    await act(async () => copyBtn.click());
    await flush();

    const footerStatus = container.querySelector('.cc-yr-footer-status')?.textContent || '';
    expect(footerStatus).toContain('保存分享长图');
    expect(footerStatus).not.toContain('截图');

    // Switching to redacted share mode enables the opaque curtain state on the full-viewport overlay.
    const redactedTab = container.querySelector('button[data-privacy-mode="redacted"]');
    await act(async () => redactedTab.click());
    expect(overlay?.getAttribute('data-privacy-mode')).toBe('redacted');
    expect(overlay?.classList.contains('is-redacted')).toBe(true);
  });

  it('labels Office version bindings as distinct attachments by latest edit rather than historical save counts', async () => {
    api.getYearReview.mockResolvedValueOnce(fullFixture);

    await act(async () => {
      root.render(<YearReviewModal onClose={vi.fn()} returnFocusRef={{ current: opener }} />);
    });
    await flush();

    const deliverablesText = container.querySelector('[data-chapter="deliverables"]')?.textContent || '';
    expect(deliverablesText).not.toContain('保存新版本');
    expect(deliverablesText).toContain('最后在线修订的 Office 附件');
    expect(deliverablesText).toContain('12 份');

    const shareSummary = buildShareSummaryText(fullFixture);
    expect(shareSummary).not.toContain('保存新版本');
    expect(shareSummary).toContain('最后在线修订');
  });

  it('exposes accessible monthly active days and turns for active and zero months via table and tap controls', async () => {
    api.getYearReview.mockResolvedValueOnce(fullFixture);

    await act(async () => {
      root.render(<YearReviewModal onClose={vi.fn()} returnFocusRef={{ current: opener }} />);
    });
    await flush();

    const chart = container.querySelector('.cc-yr-month-chart');
    expect(chart?.getAttribute('role')).not.toBe('img');

    const rows = Array.from(container.querySelectorAll('.cc-yr-month-table tbody tr'));
    expect(rows).toHaveLength(12);
    expect(rows[0].textContent).toContain('1 月');
    expect(rows[0].textContent).toContain('0 天');
    expect(rows[0].textContent).toContain('0 回合');
    expect(rows[10].textContent).toContain('11 月');
    expect(rows[10].textContent).toContain('14 天');
    expect(rows[10].textContent).toContain('185 回合');

    const readout = container.querySelector('.cc-yr-month-readout');
    expect(readout?.textContent).toContain('11 月');
    expect(readout?.textContent).toContain('14 天');
    expect(readout?.textContent).toContain('185 回合');

    const janBtn = container.querySelector('button.cc-yr-month-col[data-month="1"]');
    expect(janBtn).toBeTruthy();
    await act(async () => janBtn.click());
    expect(janBtn.getAttribute('aria-pressed')).toBe('true');
    expect(readout?.textContent).toContain('1 月');
    expect(readout?.textContent).toContain('0 天');
    expect(readout?.textContent).toContain('0 回合');
  });

  it('navigates annual letter sheets via unseal button, chapter tabs, turner buttons, and keyboard arrows while keeping starter mode single-page', async () => {
    api.getYearReview.mockResolvedValueOnce(fullFixture);

    await act(async () => {
      root.render(<YearReviewModal onClose={vi.fn()} returnFocusRef={{ current: opener }} />);
    });
    await flush();

    const dialog = container.querySelector('.cc-yr-dialog');
    expect(dialog?.getAttribute('data-active-act')).toBe('cover');
    expect(container.textContent).toContain('展信佳，陈默。');

    const tabIds = Array.from(container.querySelectorAll('[data-yr-tab]')).map((el) => (
      el.getAttribute('data-yr-tab')
    ));
    expect(tabIds).toEqual([
      'cover',
      'days',
      'ring',
      'rhythm',
      'execution',
      'archive',
      'poster',
      'atlas',
    ]);

    const prevBtn = container.querySelector('button[data-action="prev-year-review-act"]');
    const nextBtn = container.querySelector('button[data-action="next-year-review-act"]');
    expect(prevBtn?.disabled).toBe(true);
    expect(nextBtn?.disabled).toBe(false);
    expect(nextBtn?.textContent).toContain('拆信');

    const openLetterCta = container.querySelector('button[data-action="open-letter-cta"]');
    await act(async () => openLetterCta.click());
    expect(dialog?.getAttribute('data-active-act')).toBe('days');
    expect(prevBtn?.disabled).toBe(false);

    await act(async () => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(dialog?.getAttribute('data-active-act')).toBe('ring');

    await act(async () => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    expect(dialog?.getAttribute('data-active-act')).toBe('days');

    const posterTab = container.querySelector('button[data-yr-tab="poster"]');
    await act(async () => posterTab.click());
    expect(dialog?.getAttribute('data-active-act')).toBe('poster');
    expect(container.querySelector('canvas.cc-yr-poster-canvas')).toBeTruthy();

    const atlasTab = container.querySelector('button[data-yr-tab="atlas"]');
    await act(async () => atlasTab.click());
    expect(dialog?.getAttribute('data-active-act')).toBe('atlas');
    expect(nextBtn?.disabled).toBe(true);

    // Starter mode renders a single welcome letter spread without multi-act turner clutter.
    api.getYearReview.mockResolvedValueOnce(starterFixture);
    await act(async () => {
      root.render(<YearReviewModal year={2025} onClose={vi.fn()} returnFocusRef={{ current: opener }} />);
    });
    await flush();

    const starterDialog = container.querySelector('.cc-yr-dialog');
    expect(starterDialog?.getAttribute('data-active-act')).toBe('cover');
    expect(container.querySelector('button[data-action="next-year-review-act"]')).toBeNull();
  });

  it('draws both the polychrome wave poster and tri-fold annual atlas without emitting private project, task, or wiki titles', () => {
    const createCanvasRecorder = () => {
      const drawnTexts = [];
      const gradientStub = { addColorStop: () => {} };
      const ctxStub = {
        save: () => {},
        restore: () => {},
        scale: () => {},
        translate: () => {},
        rotate: () => {},
        beginPath: () => {},
        closePath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        arc: () => {},
        arcTo: () => {},
        bezierCurveTo: () => {},
        fill: () => {},
        stroke: () => {},
        fillRect: () => {},
        strokeRect: () => {},
        setLineDash: () => {},
        createRadialGradient: () => gradientStub,
        createLinearGradient: () => gradientStub,
        measureText: (text) => ({ width: String(text || '').length * 10 }),
        fillText: (text) => {
          drawnTexts.push(String(text));
        },
      };
      return {
        drawnTexts,
        canvas: { width: 0, height: 0, getContext: () => ctxStub },
      };
    };

    const posterRec = createCanvasRecorder();
    expect(drawYearReviewPosterOnCanvas(posterRec.canvas, fullFixture, { scale: 2 })).toBe(true);
    expect(posterRec.canvas.width).toBe(1440);
    expect(posterRec.canvas.height).toBe(2000);
    const posterCombined = posterRec.drawnTexts.join('\n');
    expect(posterCombined).toContain('跨端调度指挥官');
    expect(posterCombined).toContain('96');
    expect(posterCombined).toContain('318');
    expect(posterCombined).not.toContain('Q4 财报自动化');
    expect(posterCombined).not.toContain('修复生产迁移锁超时');
    expect(posterCombined).not.toContain('PostgreSQL 发布门禁规范');

    const atlasLandscape = createCanvasRecorder();
    expect(drawYearReviewAtlasOnCanvas(atlasLandscape.canvas, fullFixture, { scale: 2, portrait: false, showDaily: false })).toBe(true);
    expect(atlasLandscape.canvas.width).toBe(2880);
    expect(atlasLandscape.canvas.height).toBe(1720);
    const atlasCombined = atlasLandscape.drawnTexts.join('\n');
    expect(atlasCombined).toContain('年度全景');
    expect(atlasCombined).toContain('仅显示每周活跃天数');
    expect(atlasCombined).not.toContain('Q4 财报自动化');
    expect(atlasCombined).not.toContain('修复生产迁移锁超时');
    expect(atlasCombined).not.toContain('PostgreSQL 发布门禁规范');

    const atlasPortrait = createCanvasRecorder();
    expect(drawYearReviewAtlasOnCanvas(atlasPortrait.canvas, fullFixture, { scale: 2, portrait: true, showDaily: true })).toBe(true);
    expect(atlasPortrait.canvas.width).toBe(1440);
    expect(atlasPortrait.canvas.height).toBe(2400);
    expect(atlasPortrait.drawnTexts.join('\n')).toContain('逐日活跃分布');
  });

  it('supports personal revisit and cross-month journey chapters, atlas jump & focus return, export controls, and sound toggle', async () => {
    const richStoryFixture = {
      ...fullFixture,
      project_series: [
        { label: '年度架构演进', count: 64, months: 4, monthly: [0, 12, 0, 0, 18, 0, 0, 14, 0, 0, 20, 0] },
      ],
      revisit: {
        label: '年度架构演进',
        gap_days: 99,
        start_day: 40,
        end_day: 139,
        start_date: '2026-02-10',
        end_date: '2026-05-20',
        before_title: '起草架构基线与接口契约',
        after_title: '压测网关与多端同步回归',
        active_days: [40, 139, 220, 310],
      },
      journey: [
        { date: '02/10', day: 40, title: '起草架构基线与接口契约', project: '年度架构演进' },
        { date: '05/20', day: 139, title: '压测网关与多端同步回归', project: '年度架构演进' },
        { date: '11/15', day: 318, title: '核对秋季发布会落地页终稿', project: '秋季产品焕新' },
      ],
      cross_month_links: 2,
    };
    api.getYearReview.mockResolvedValueOnce(richStoryFixture);

    await act(async () => {
      root.render(<YearReviewModal onClose={vi.fn()} returnFocusRef={{ current: opener }} />);
    });
    await flush();

    const dialog = container.querySelector('.cc-yr-dialog');
    expect(container.querySelector('[data-yr-spread="revisit"]')?.textContent).toContain('99');
    expect(container.querySelector('[data-yr-spread="revisit"]')?.textContent).toContain('起草架构基线与接口契约');
    expect(container.querySelector('[data-yr-spread="chain"]')?.textContent).toContain('跨越 278 天');

    // Navigate to Annual Map (atlas), jump into Rhythm via miniature tile, then return to Atlas with focus restored.
    await act(async () => {
      container.querySelector('button[data-yr-tab="atlas"]').click();
    });
    expect(dialog.getAttribute('data-active-act')).toBe('atlas');

    const rhythmTile = container.querySelector('button.cc-yr-atlas-tile[data-atlas-jump="rhythm"]');
    expect(rhythmTile).toBeTruthy();
    rhythmTile.focus();
    await act(async () => rhythmTile.click());
    expect(dialog.getAttribute('data-active-act')).toBe('rhythm');

    const backToAtlasBtn = container.querySelector('button[data-action="back-to-atlas"]');
    expect(backToAtlasBtn).toBeTruthy();
    await act(async () => backToAtlasBtn.click());
    expect(dialog.getAttribute('data-active-act')).toBe('atlas');
    expect(document.activeElement).toBe(rhythmTile);

    // Atlas export preview mode toggles daily activity disclosure and portrait/landscape orientation.
    await act(async () => {
      container.querySelector('button[data-action="toggle-atlas-export"]').click();
    });
    const dailyBtn = container.querySelector('button[data-action="toggle-atlas-daily"]');
    expect(dailyBtn?.getAttribute('aria-pressed')).toBe('false');
    await act(async () => dailyBtn.click());
    expect(dailyBtn?.getAttribute('aria-pressed')).toBe('true');

    const orientBtn = container.querySelector('button[data-action="toggle-atlas-orientation"]');
    await act(async () => orientBtn.click());
    expect(container.querySelector('.cc-yr-sheet--atlas')?.classList.contains('is-portrait')).toBe(true);

    // Sound mute/unmute toggle operates safely even without WebAudio hardware.
    const soundBtn = container.querySelector('button[data-action="toggle-letter-sound"]');
    expect(soundBtn).toBeTruthy();
    const initialPressed = soundBtn.getAttribute('aria-pressed');
    await act(async () => soundBtn.click());
    expect(soundBtn.getAttribute('aria-pressed')).not.toBe(initialPressed);
  });

  it('marks every inactive annual-letter spread inert while keeping the active spread interactive', async () => {
    api.getYearReview.mockResolvedValueOnce(fullFixture);

    await act(async () => {
      root.render(<YearReviewModal onClose={vi.fn()} returnFocusRef={{ current: opener }} />);
    });
    await flush();

    const getSpread = (id) => container.querySelector(`[data-yr-spread="${id}"]`);
    expect(getSpread('cover')?.hasAttribute('inert')).toBe(false);
    expect(getSpread('days')?.hasAttribute('inert')).toBe(true);
    expect(getSpread('ring')?.hasAttribute('inert')).toBe(true);
    expect(getSpread('rhythm')?.hasAttribute('inert')).toBe(true);
    expect(getSpread('execution')?.hasAttribute('inert')).toBe(true);
    expect(getSpread('archive')?.hasAttribute('inert')).toBe(true);
    expect(getSpread('poster')?.hasAttribute('inert')).toBe(true);
    expect(getSpread('atlas')?.hasAttribute('inert')).toBe(true);

    const rhythmTab = container.querySelector('button[data-yr-tab="rhythm"]');
    await act(async () => rhythmTab.click());

    expect(getSpread('cover')?.hasAttribute('inert')).toBe(true);
    expect(getSpread('rhythm')?.hasAttribute('inert')).toBe(false);
    expect(getSpread('execution')?.hasAttribute('inert')).toBe(true);
  });

  it('moves focus out of hidden or newly disabled controls on chapter turns in both directions while keeping usable controls focused', async () => {
    api.getYearReview.mockResolvedValueOnce(fullFixture);

    await act(async () => {
      root.render(<YearReviewModal onClose={vi.fn()} returnFocusRef={{ current: opener }} />);
    });
    await flush();

    const dialog = container.querySelector('.cc-yr-dialog');
    const rhythmTab = container.querySelector('button[data-yr-tab="rhythm"]');
    await act(async () => rhythmTab.click());
    expect(dialog.getAttribute('data-active-act')).toBe('rhythm');

    // 1. Focus inside outgoing spread (February button) -> ArrowRight moves to execution
    // and relocates focus so pressing Enter cannot trigger hidden February.
    const febBtn = container.querySelector('button.cc-yr-month-col[data-month="2"]');
    febBtn.focus();
    expect(document.activeElement).toBe(febBtn);

    await act(async () => {
      document.activeElement.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
      );
    });
    expect(dialog.getAttribute('data-active-act')).toBe('execution');
    expect(document.activeElement).toBe(container.querySelector('button[data-yr-tab="execution"]'));
    expect(document.activeElement.closest('[inert]')).toBeNull();

    await act(async () => document.activeElement.click());
    expect(dialog.getAttribute('data-active-act')).toBe('execution');
    expect(febBtn.getAttribute('aria-pressed')).toBe('false');

    // Same when pressing ArrowLeft from an in-spread control on Rhythm -> Ring.
    await act(async () => rhythmTab.click());
    febBtn.focus();
    await act(async () => {
      document.activeElement.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }),
      );
    });
    expect(dialog.getAttribute('data-active-act')).toBe('ring');
    expect(document.activeElement).toBe(container.querySelector('button[data-yr-tab="ring"]'));

    // 2. Forward turner: usable Next button keeps focus on intermediate turns,
    // then relocates focus when Next disables on Atlas so ArrowLeft still works.
    const nextBtn = container.querySelector('button[data-action="next-year-review-act"]');
    const prevBtn = container.querySelector('button[data-action="prev-year-review-act"]');
    await act(async () => container.querySelector('button[data-yr-tab="poster"]').click());
    nextBtn.focus();
    await act(async () => nextBtn.click()); // poster -> atlas (Next becomes disabled)
    expect(dialog.getAttribute('data-active-act')).toBe('atlas');
    expect(nextBtn.disabled).toBe(true);
    expect(document.activeElement).toBe(container.querySelector('button[data-yr-tab="atlas"]'));

    await act(async () => {
      document.activeElement.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }),
      );
    });
    expect(dialog.getAttribute('data-active-act')).toBe('poster');

    // 3. Backward turner: usable Prev button keeps focus on intermediate turns,
    // then relocates focus when Prev disables on Cover so ArrowRight still works.
    await act(async () => container.querySelector('button[data-yr-tab="days"]').click());
    prevBtn.focus();
    await act(async () => prevBtn.click()); // days -> cover (Prev becomes disabled)
    expect(dialog.getAttribute('data-active-act')).toBe('cover');
    expect(prevBtn.disabled).toBe(true);
    expect(document.activeElement).toBe(container.querySelector('button[data-yr-tab="cover"]'));

    await act(async () => {
      document.activeElement.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
      );
    });
    expect(dialog.getAttribute('data-active-act')).toBe('days');
  });

  it('does not infer single-machine execution when authorized_devices is 0 alongside historical remote calls or channel-only setups', async () => {
    const revokedDevicesFixture = {
      ...fullFixture,
      chapters: ['rhythm', 'execution'],
      connected_channels: [],
      execution: {
        ...fullFixture.execution,
        total_tool_calls: 2,
        file_actions: 2,
        command_actions: 0,
        delegation_actions: 0,
        memory_actions: 0,
        surface_actions: 0,
        other_actions: 0,
        remote_target_calls: 2,
        authorized_devices: 0,
      },
    };
    api.getYearReview.mockResolvedValueOnce(revokedDevicesFixture);

    await act(async () => {
      root.render(<YearReviewModal onClose={vi.fn()} returnFocusRef={{ current: opener }} />);
    });
    await flush();

    const execSection = container.querySelector('[data-chapter="execution"]');
    expect(execSection?.textContent).toContain('当前无有效授权环境');
    expect(execSection?.textContent).toContain('跨端调度 2 次');
    expect(execSection?.textContent).not.toContain('单机');

    // Channel-only setup with zero tool executions and zero authorized devices.
    const channelOnlyFixture = {
      ...fullFixture,
      chapters: ['rhythm', 'execution'],
      connected_channels: ['微信'],
      execution: {
        total_tool_calls: 0,
        file_actions: 0,
        command_actions: 0,
        delegation_actions: 0,
        memory_actions: 0,
        surface_actions: 0,
        other_actions: 0,
        remote_target_calls: 0,
        authorized_devices: 0,
      },
    };
    api.getYearReview.mockResolvedValueOnce(channelOnlyFixture);
    await act(async () => {
      root.render(<YearReviewModal year={2025} onClose={vi.fn()} returnFocusRef={{ current: opener }} />);
    });
    await flush();

    const channelExecText = container.querySelector('[data-chapter="execution"]')?.textContent || '';
    expect(channelExecText).toContain('微信');
    expect(channelExecText).toContain('当前无有效授权环境');
    expect(channelExecText).not.toContain('单机');
    expect(channelExecText).not.toContain('累计 0 次动手执行');
  });

  it('relocates focus to the incoming chapter tab when scroll reset pushes focused footer controls below the dialog viewport while preserving visible desktop footer focus', async () => {
    api.getYearReview.mockResolvedValueOnce(fullFixture);

    await act(async () => {
      root.render(<YearReviewModal onClose={vi.fn()} returnFocusRef={{ current: opener }} />);
    });
    await flush();

    const dialog = container.querySelector('.cc-yr-dialog');
    const prevBtn = container.querySelector('button[data-action="prev-year-review-act"]');
    const nextBtn = container.querySelector('button[data-action="next-year-review-act"]');
    const copyBtn = container.querySelector('.cc-yr-footer button[data-action="copy-share-summary"]');
    const exportBtn = container.querySelector('.cc-yr-footer button[data-action="export-share-poster"]');
    const footerControls = [prevBtn, nextBtn, copyBtn, exportBtn];

    let mode = 'short';
    vi.spyOn(dialog, 'getBoundingClientRect').mockImplementation(() => (
      mode === 'short'
        ? { top: 10, bottom: 310, left: 8, right: 560, width: 552, height: 300 }
        : { top: 56, bottom: 792, left: 210, right: 1090, width: 880, height: 736 }
    ));
    footerControls.forEach((btn) => {
      vi.spyOn(btn, 'getBoundingClientRect').mockImplementation(() => (
        mode === 'short'
          ? {
              top: 782 - dialog.scrollTop,
              bottom: 816 - dialog.scrollTop,
              left: 180,
              right: 280,
              width: 100,
              height: 34,
            }
          : { top: 742, bottom: 776, left: 320, right: 420, width: 100, height: 34 }
      ));
    });
    Array.from(container.querySelectorAll('[data-yr-tab]')).forEach((tab) => {
      vi.spyOn(tab, 'getBoundingClientRect').mockImplementation(() => ({
        top: (mode === 'short' ? 22 : 78) - dialog.scrollTop,
        bottom: (mode === 'short' ? 50 : 110) - dialog.scrollTop,
        left: 260,
        right: 312,
        width: 52,
        height: 28,
      }));
    });

    const expectActiveInsideDialog = () => {
      const dRect = dialog.getBoundingClientRect();
      const aRect = document.activeElement.getBoundingClientRect();
      expect(aRect.top).toBeGreaterThanOrEqual(dRect.top - 1);
      expect(aRect.bottom).toBeLessThanOrEqual(dRect.bottom + 1);
      expect(aRect.left).toBeGreaterThanOrEqual(dRect.left - 1);
      expect(aRect.right).toBeLessThanOrEqual(dRect.right + 1);
    };

    // 1. Short screen forward: scroll to footer on Cover, focus Next, trigger turn -> Days.
    dialog.scrollTop = 516;
    nextBtn.focus();
    await act(async () => nextBtn.click());
    expect(dialog.scrollTop).toBe(0);
    expect(dialog.getAttribute('data-active-act')).toBe('days');
    expect(document.activeElement).toBe(container.querySelector('button[data-yr-tab="days"]'));
    expectActiveInsideDialog();

    // 2. Short screen backward: scroll to footer on Atlas, focus Prev, trigger turn -> Poster.
    await act(async () => container.querySelector('button[data-yr-tab="atlas"]').click());
    dialog.scrollTop = 516;
    prevBtn.focus();
    await act(async () => prevBtn.click());
    expect(dialog.scrollTop).toBe(0);
    expect(dialog.getAttribute('data-active-act')).toBe('poster');
    expect(document.activeElement).toBe(container.querySelector('button[data-yr-tab="poster"]'));
    expectActiveInsideDialog();

    // 3. Short screen footer share buttons with ArrowLeft / ArrowRight in both directions.
    await act(async () => container.querySelector('button[data-yr-tab="execution"]').click());
    dialog.scrollTop = 516;
    copyBtn.focus();
    await act(async () => {
      document.activeElement.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }),
      );
    });
    expect(dialog.scrollTop).toBe(0);
    expect(dialog.getAttribute('data-active-act')).toBe('rhythm');
    expect(document.activeElement).toBe(container.querySelector('button[data-yr-tab="rhythm"]'));
    expectActiveInsideDialog();

    dialog.scrollTop = 516;
    exportBtn.focus();
    await act(async () => {
      document.activeElement.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
      );
    });
    expect(dialog.scrollTop).toBe(0);
    expect(dialog.getAttribute('data-active-act')).toBe('execution');
    expect(document.activeElement).toBe(container.querySelector('button[data-yr-tab="execution"]'));
    expectActiveInsideDialog();

    // 4. Normal desktop viewport: footer controls remain inside dialog viewport and keep focus.
    mode = 'desktop';
    prevBtn.focus();
    await act(async () => prevBtn.click());
    expect(dialog.getAttribute('data-active-act')).toBe('rhythm');
    expect(document.activeElement).toBe(prevBtn);
    expectActiveInsideDialog();

    copyBtn.focus();
    await act(async () => {
      document.activeElement.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
      );
    });
    expect(dialog.getAttribute('data-active-act')).toBe('execution');
    expect(document.activeElement).toBe(copyBtn);
    expectActiveInsideDialog();
  });

  it('adapts poster and annual atlas palettes, surfaces, and typography across light, dark, liquid, liquid-green, tide, and tide-night themes', () => {
    const rootEl = document.createElement('html');

    rootEl.setAttribute('data-theme', 'light');
    const lightPalette = resolveYearReviewPosterPalette(rootEl);
    expect(lightPalette.isDark).toBe(false);
    expect(lightPalette.useSerifDisplay).toBe(true);
    expect(lightPalette.surface.toLowerCase()).toBe('#ffffff');
    expect(lightPalette.accent.toLowerCase()).toBe('#29bc95');
    expect(lightPalette.waveColors.every((c) => !/#de8a4e|#c8583c/i.test(c))).toBe(true);

    rootEl.setAttribute('data-theme', 'dark');
    const darkPalette = resolveYearReviewPosterPalette(rootEl);
    expect(darkPalette.isDark).toBe(true);
    expect(darkPalette.useSerifDisplay).toBe(true);
    expect(darkPalette.surface).not.toBe(lightPalette.surface);

    rootEl.setAttribute('data-theme', 'liquid');
    rootEl.removeAttribute('data-liquid-variant');
    const liquidPalette = resolveYearReviewPosterPalette(rootEl);
    expect(liquidPalette.isDark).toBe(false);
    expect(liquidPalette.useSerifDisplay).toBe(true);
    expect(liquidPalette.surface.toLowerCase()).toBe('#f7f9fe');
    expect(liquidPalette.accent.toLowerCase()).toBe('#5662d9');
    expect(liquidPalette.secondaryAccent.toLowerCase()).toBe('#7548cf');

    rootEl.setAttribute('data-theme', 'liquid');
    rootEl.setAttribute('data-liquid-variant', 'green');
    const liquidGreenPalette = resolveYearReviewPosterPalette(rootEl);
    expect(liquidGreenPalette.isDark).toBe(true);
    expect(liquidGreenPalette.useSerifDisplay).toBe(true);
    expect(liquidGreenPalette.accent.toLowerCase()).toBe('#29bc95');

    rootEl.removeAttribute('data-liquid-variant');
    rootEl.setAttribute('data-theme', 'tide');
    rootEl.setAttribute('data-tide', 'sun');
    const tideDayPalette = resolveYearReviewPosterPalette(rootEl);
    expect(tideDayPalette.isDark).toBe(false);
    expect(tideDayPalette.useSerifDisplay).toBe(true);
    expect(tideDayPalette.accent.toLowerCase()).toBe('#885b19');

    rootEl.setAttribute('data-tide', 'fog');
    expect(resolveYearReviewPosterPalette(rootEl).accent.toLowerCase()).toBe('#795732');

    rootEl.setAttribute('data-tide', 'dusk');
    expect(resolveYearReviewPosterPalette(rootEl).accent.toLowerCase()).toBe('#914f37');

    rootEl.setAttribute('data-tide', 'rain');
    expect(resolveYearReviewPosterPalette(rootEl).accent.toLowerCase()).toBe('#365f76');

    rootEl.setAttribute('data-tide', 'night');
    const tideNightPalette = resolveYearReviewPosterPalette(rootEl);
    expect(tideNightPalette.isDark).toBe(true);
    expect(tideNightPalette.useSerifDisplay).toBe(true);
    expect(tideNightPalette.accent.toLowerCase()).toBe('#abd9e5');

    const fallbackPalette = resolveYearReviewPosterPalette(null);
    expect(fallbackPalette.themeId).toBe('light');
    expect(fallbackPalette.accent.toLowerCase()).toBe('#29bc95');

    // Verify both Poster and Annual Atlas canvases use theme-specific surface stock and display font
    const recordCanvasRun = (drawFn, el) => {
      const fills = [];
      const fonts = [];
      const gradientStub = { addColorStop: () => {} };
      const ctxStub = {
        save: () => {},
        restore: () => {},
        scale: () => {},
        translate: () => {},
        beginPath: () => {},
        closePath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        arc: () => {},
        arcTo: () => {},
        bezierCurveTo: () => {},
        fill: function fill() { fills.push(String(this.fillStyle || '').toLowerCase()); },
        stroke: () => {},
        fillRect: function fillRect() { fills.push(String(this.fillStyle || '').toLowerCase()); },
        setLineDash: () => {},
        createRadialGradient: () => gradientStub,
        createLinearGradient: () => gradientStub,
        measureText: (text) => ({ width: String(text || '').length * 10 }),
        fillText: function fillText() { fonts.push(String(this.font || '')); },
      };
      const canvas = { width: 0, height: 0, getContext: () => ctxStub };
      expect(drawFn(canvas, fullFixture, { scale: 2, rootEl: el })).toBe(true);
      return { fills, fonts };
    };

    const lightEl = document.createElement('html');
    lightEl.setAttribute('data-theme', 'light');
    const lightPoster = recordCanvasRun(drawYearReviewPosterOnCanvas, lightEl);
    expect(lightPoster.fills[0]).toBe('#ffffff');
    expect(lightPoster.fonts.some((f) => f.includes('Inter Variable'))).toBe(true);
    const lightAtlas = recordCanvasRun(drawYearReviewAtlasOnCanvas, lightEl);
    expect(lightAtlas.fills[0]).toBe('#ffffff');
    expect(lightAtlas.fills).not.toContain('#fff9eb');

    const darkEl = document.createElement('html');
    darkEl.setAttribute('data-theme', 'dark');
    const darkAtlas = recordCanvasRun(drawYearReviewAtlasOnCanvas, darkEl);
    expect(darkAtlas.fills[0]).toBe('#232325');

    const liquidEl = document.createElement('html');
    liquidEl.setAttribute('data-theme', 'liquid');
    const liquidAtlas = recordCanvasRun(drawYearReviewAtlasOnCanvas, liquidEl);
    expect(liquidAtlas.fills[0]).toBe('#f7f9fe');

    const tideEl = document.createElement('html');
    tideEl.setAttribute('data-theme', 'tide');
    tideEl.setAttribute('data-tide', 'sun');
    const tidePoster = recordCanvasRun(drawYearReviewPosterOnCanvas, tideEl);
    expect(tidePoster.fills[0]).toBe('#faf8f2');
    expect(tidePoster.fonts[0]).toContain('Songti SC');
    const tideAtlas = recordCanvasRun(drawYearReviewAtlasOnCanvas, tideEl);
    expect(tideAtlas.fills[0]).toBe('#fffdf8');
  });

  it('rerenders the poster preview canvas with matching #885b19 accent when switching dynamically to tide sun', async () => {
    const strokeColors = [];
    const gradientStub = { addColorStop: () => {} };
    const ctxStub = {
      save: () => {},
      restore: () => {},
      scale: () => {},
      beginPath: () => {},
      closePath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      arc: () => {},
      arcTo: () => {},
      bezierCurveTo: () => {},
      fill: () => {},
      stroke: function stroke() {
        strokeColors.push(String(this.strokeStyle || '').toLowerCase());
      },
      fillRect: () => {},
      setLineDash: () => {},
      createRadialGradient: () => gradientStub,
      createLinearGradient: () => gradientStub,
      measureText: (text) => ({ width: String(text || '').length * 10 }),
      fillText: () => {},
    };
    HTMLCanvasElement.prototype.getContext.mockImplementation(() => ctxStub);

    await act(async () => {
      document.documentElement.setAttribute('data-theme', 'light');
      document.documentElement.removeAttribute('data-tide');
      await Promise.resolve();
    });
    api.getYearReview.mockResolvedValueOnce(fullFixture);

    await act(async () => {
      root.render(<YearReviewModal onClose={vi.fn()} returnFocusRef={{ current: opener }} />);
    });
    await flush();

    await act(async () => {
      container.querySelector('button[data-yr-tab="poster"]').click();
    });
    await flush();
    expect(strokeColors).toContain('#29bc95');

    strokeColors.length = 0;
    await act(async () => {
      document.documentElement.setAttribute('data-theme', 'tide');
      document.documentElement.setAttribute('data-tide', 'sun');
      await Promise.resolve();
    });
    await flush();
    expect(strokeColors).toContain('#885b19');

    await act(async () => {
      document.documentElement.setAttribute('data-theme', 'light');
      document.documentElement.removeAttribute('data-tide');
      await Promise.resolve();
    });
  });

  it('truncates long user and partner names on the poster canvas before the top-right astrolabe while preserving the full redacted label', () => {
    const drawnCalls = [];
    const gradientStub = { addColorStop: () => {} };
    const measureRealistic = (text) => {
      let width = 0;
      for (const ch of Array.from(String(text || ''))) {
        width += ch.charCodeAt(0) > 255 ? 12.5 : 6.8;
      }
      return { width };
    };
    const ctxStub = {
      save: () => {},
      restore: () => {},
      scale: () => {},
      beginPath: () => {},
      closePath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      arc: () => {},
      arcTo: () => {},
      bezierCurveTo: () => {},
      fill: () => {},
      stroke: () => {},
      fillRect: () => {},
      setLineDash: () => {},
      createRadialGradient: () => gradientStub,
      createLinearGradient: () => gradientStub,
      measureText: measureRealistic,
      fillText: (text, x, y) => {
        drawnCalls.push({ text: String(text), x, y, width: measureRealistic(text).width });
      },
    };
    const canvas = { width: 0, height: 0, getContext: () => ctxStub };

    const longNamesFixture = {
      ...fullFixture,
      display_name: '华东区域客户支持中心项目交付负责人',
      top_partner: {
        ...fullFixture.top_partner,
        display_name: '华东区域销售与客户关系管理智能协作助理',
      },
    };

    const ok = drawYearReviewPosterOnCanvas(canvas, longNamesFixture, { scale: 2 });
    expect(ok).toBe(true);

    const byline = drawnCalls.find((c) => c.y === 108);
    expect(byline).toBeTruthy();
    expect(byline.text.endsWith(' · 脱敏分享视图')).toBe(true);
    expect(byline.text).toContain(' × ');
    expect(byline.text).toContain('…');
    expect(byline.x + byline.width).toBeLessThanOrEqual(550);
  });

  it('themes every sheet, envelope, and engraving token per CatsCo theme without hardcoded parchment hexes while meeting WCAG AA contrast', () => {
    const yrCss = readFileSync(resolve(process.cwd(), 'src/css/year-review.css'), 'utf8');
    const modalJsx = readFileSync(resolve(process.cwd(), 'src/views/year-review-modal.jsx'), 'utf8');
    const sysCss = readFileSync(resolve(process.cwd(), 'src/css/catsco-ui-system.css'), 'utf8');

    // No hardcoded parchment/cinnabar/blue hexes inside JSX components
    expect(modalJsx).not.toMatch(/#[0-9a-fA-F]{3,8}/);

    const parseHex = (hex) => {
      const clean = hex.trim().replace('#', '');
      return [0, 2, 4].map((i) => parseInt(clean.slice(i, i + 2), 16));
    };
    const luminanceRgb = ([r, g, b]) => {
      const lin = [r, g, b].map((c) => {
        const s = c / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return lin[0] * 0.2126 + lin[1] * 0.7152 + lin[2] * 0.0722;
    };
    const contrastHex = (fgHex, bgHex) => {
      const [hi, lo] = [luminanceRgb(parseHex(fgHex)), luminanceRgb(parseHex(bgHex))].sort((a, b) => b - a);
      return (hi + 0.05) / (lo + 0.05);
    };

    const extractTokens = (blockRe) => {
      const match = yrCss.match(blockRe);
      expect(match).toBeTruthy();
      return Object.fromEntries(
        [...match[1].matchAll(/(--yr-[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]),
      );
    };

    const baseTokens = extractTokens(/\.cc-yr-overlay,\s*\.cc-yr-empty-banner\s*\{([^}]+)\}/);
    const darkTokens = {
      ...baseTokens,
      ...extractTokens(/:root\[data-theme="dark"\]\s*\.cc-yr-overlay,\s*:root\[data-theme="dark"\]\s*\.cc-yr-empty-banner\s*\{([^}]+)\}/),
    };
    const liquidTokens = {
      ...baseTokens,
      ...extractTokens(/:root\[data-theme="liquid"\]\s*\.cc-yr-overlay,\s*:root\[data-theme="liquid"\]\s*\.cc-yr-empty-banner\s*\{([^}]+)\}/),
    };
    const liquidGreenTokens = {
      ...liquidTokens,
      ...extractTokens(/:root\[data-theme="liquid"\]\[data-liquid-variant="green"\]\s*\.cc-yr-overlay,\s*:root\[data-theme="liquid"\]\[data-liquid-variant="green"\]\s*\.cc-yr-empty-banner\s*\{([^}]+)\}/),
    };
    const tideTokens = {
      ...baseTokens,
      ...extractTokens(/:root\[data-theme="tide"\]\s*\.cc-yr-overlay,\s*:root\[data-theme="tide"\]\s*\.cc-yr-empty-banner\s*\{([^}]+)\}/),
    };
    const tideNightTokens = {
      ...tideTokens,
      ...extractTokens(/:root\[data-theme="tide"\]\[data-tide="night"\]\s*\.cc-yr-overlay,\s*:root\[data-theme="tide"\]\[data-tide="night"\]\s*\.cc-yr-empty-banner\s*\{([^}]+)\}/),
    };

    // Light, dark, liquid, liquid-green, tide, and tide-night each have distinct native paper stock
    expect(baseTokens['--yr-paper'].toLowerCase()).toBe('#ffffff');
    expect(darkTokens['--yr-paper'].toLowerCase()).toBe('#232326');
    expect(liquidTokens['--yr-paper'].toLowerCase()).toBe('#f8faff');
    expect(liquidGreenTokens['--yr-paper'].toLowerCase()).toBe('#1b201f');
    expect(tideTokens['--yr-paper'].toLowerCase()).toBe('#faf7ef');
    expect(tideNightTokens['--yr-paper'].toLowerCase()).toBe('#172b40');

    // All 6 themes pair theme-native paper stock and UI chrome (--cc-font-sans) with literary serif folio voices
    expect(baseTokens['--yr-font-display']).toContain('Songti SC');
    expect(baseTokens['--yr-font-sans']).toContain('--cc-font-sans');
    expect(tideTokens['--yr-font-display']).toContain('Songti SC');

    const rootSysTokens = Object.fromEntries(
      [...sysCss.match(/:root\s*\{([^}]+)\}/)[1].matchAll(/(--cc-[\w-]+):\s*([^;]+);/g)]
        .map((m) => [m[1], m[2].trim()]),
    );
    expect(contrastHex(rootSysTokens['--cc-focus-ring'], baseTokens['--yr-desk'])).toBeGreaterThanOrEqual(3);

    const resolveHex = (val, fallback) => (/^#[0-9a-fA-F]{6}$/.test(val || '') ? val : fallback);
    const themeSuites = [
      ['light', baseTokens, '#147c65', '#1d687d'],
      ['dark', darkTokens, '#5fd8b6', '#f3c76b'],
      ['liquid', liquidTokens, '#4652c5', '#7548cf'],
      ['liquid-green', liquidGreenTokens, '#7be0c1', '#f3c76b'],
      ['tide', tideTokens, '#365f76', '#795732'],
      ['tide-night', tideNightTokens, '#abd9e5', '#e8c37d'],
    ];

    themeSuites.forEach(([name, t, primaryFallback, peakFallback]) => {
      const paper = t['--yr-paper'];
      const ink = resolveHex(t['--yr-paper-ink'], '#1f1f1f');
      const muted = resolveHex(t['--yr-paper-muted'], '#52555c');
      const primary = resolveHex(t['--yr-ink-primary'], primaryFallback);
      const peak = resolveHex(t['--yr-ink-peak'], peakFallback);
      expect(contrastHex(ink, paper), `${name} paper-ink`).toBeGreaterThanOrEqual(11);
      expect(contrastHex(muted, paper), `${name} paper-muted`).toBeGreaterThanOrEqual(4.5);
      expect(contrastHex(primary, paper), `${name} ink-primary`).toBeGreaterThanOrEqual(4.5);
      expect(contrastHex(peak, paper), `${name} ink-peak`).toBeGreaterThanOrEqual(4.5);
    });
  });

  it('never fabricates daily dates, daily counts, blank zero-filled heatmaps, or monthly tool spreads when granular series are absent', async () => {
    // 1. Legacy monthly-only payload: 3 Jan turns on 3 active days, 3-day streak, 1 file action across 2 active months
    const legacyMonthlyOnly = {
      year: 2026,
      mode: 'full',
      display_name: '旧版用户',
      companion_days: 90,
      active_days: 4,
      longest_streak_days: 3,
      user_messages: 2,
      partner_replies: 2,
      busiest_month: 1,
      monthly_active_days: [3, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      monthly_turns: [3, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      chapters: ['rhythm', 'execution'],
      execution: {
        total_tool_calls: 1,
        file_actions: 1,
      },
      deliverables: {},
      memory: {},
      evolution: {},
    };

    const normLegacy = normalizeYearReview(legacyMonthlyOnly);
    expect(normLegacy.hasDailyTurns).toBe(false);
    expect(normLegacy.dailyTurns).toEqual([]);
    expect(normLegacy.firstActiveDate).toBe('');
    expect(normLegacy.lastActiveDate).toBe('');
    expect(normLegacy.streakStartDate).toBe('');
    expect(normLegacy.streakEndDate).toBe('');

    // 1 file action must stay count=1 with no invented per-month [1, 1] distribution
    expect(normLegacy.toolSeries).toHaveLength(1);
    expect(normLegacy.toolSeries[0].count).toBe(1);
    expect(normLegacy.toolSeries[0].monthly).toEqual([]);
    expect(normLegacy.toolSeries[0].months).toBe(0);

    // Without daily_turns, the 365-day ring chapter is omitted rather than drawn blank or fabricated
    const legacyActIds = buildYearReviewActs(normLegacy).map((a) => a.id);
    expect(legacyActIds).not.toContain('ring');

    // 2. Older zero-filled snapshot payload (active_days=120, daily_turns=[0 x 365]) also marks hasDailyTurns=false
    const zeroFilledSnapshot = {
      ...legacyMonthlyOnly,
      active_days: 120,
      daily_turns: Array(365).fill(0),
    };
    const normSnap = normalizeYearReview(zeroFilledSnapshot);
    expect(normSnap.hasDailyTurns).toBe(false);
    expect(normSnap.dailyTurns).toEqual([]);

    api.getYearReview.mockResolvedValueOnce(zeroFilledSnapshot);
    await act(async () => {
      root.render(<YearReviewModal onClose={vi.fn()} returnFocusRef={{ current: opener }} />);
    });
    await flush();

    const daysText = container.querySelector('[data-yr-spread="days"]')?.textContent || '';
    expect(daysText).not.toContain('年的第一次协作，始于');
    expect(daysText).not.toContain('最近一次落笔');
    expect(container.querySelector('[data-yr-spread="ring"]')).toBeNull();

    // Atlas export preview does not offer misleading daily disclosure toggle when daily_turns is absent
    await act(async () => {
      container.querySelector('button[data-yr-tab="atlas"]').click();
    });
    await act(async () => {
      container.querySelector('button[data-action="toggle-atlas-export"]').click();
    });
    expect(container.querySelector('button[data-action="toggle-atlas-daily"]')).toBeNull();
  });

  it('keeps Annual Atlas export preview and exported PNG statistics identical across Office, memory, skills, and journey in both orientations, and pairs busiestMonth with its own turns', async () => {
    // Jan: 2 days & 2 turns (higher day-weighted score 2002 -> busiest_month = 1)
    // Feb: 1 day & 10 turns (higher turn count, must NOT be paired with "1 月")
    const parityFixture = {
      ...fullFixture,
      busiest_month: 1,
      monthly_active_days: [2, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      monthly_turns: [2, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      daily_turns: buildFixtureDailyTurns(
        2026,
        [2, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
        [2, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      ),
      deliverables: {
        ...fullFixture.deliverables,
        files_count: 5,
        office_revisions: 4,
        annotated_reviews: 2,
        projects_count: 0,
      },
      memory: {
        wiki_count: 12,
        wiki_titles: ['私有知识条目'],
      },
      evolution: {
        owned_bots_count: 2,
        skill_evolutions: 3,
        skill_publications: 1,
      },
      revisit: {
        label: '私有长线课题',
        gap_days: 45,
        start_day: 5,
        end_day: 50,
        start_date: '2026-01-06',
        end_date: '2026-02-20',
      },
    };

    const recordAtlasTexts = (opts) => {
      const texts = [];
      const gradientStub = { addColorStop: () => {} };
      const ctxStub = {
        save: () => {},
        restore: () => {},
        scale: () => {},
        translate: () => {},
        beginPath: () => {},
        closePath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        arc: () => {},
        arcTo: () => {},
        bezierCurveTo: () => {},
        fill: () => {},
        stroke: () => {},
        fillRect: () => {},
        setLineDash: () => {},
        createRadialGradient: () => gradientStub,
        createLinearGradient: () => gradientStub,
        measureText: (t) => ({ width: String(t || '').length * 8 }),
        fillText: (t) => { texts.push(String(t)); },
      };
      const canvas = { width: 0, height: 0, getContext: () => ctxStub };
      expect(drawYearReviewAtlasOnCanvas(canvas, parityFixture, opts)).toBe(true);
      return texts;
    };

    const landscapePngTexts = recordAtlasTexts({ scale: 2, portrait: false, showDaily: false });
    const portraitPngTexts = recordAtlasTexts({ scale: 2, portrait: true, showDaily: true });

    // P2 #4: 1 月 must NEVER be paired with 10 回合 (February's turns)!
    expect(landscapePngTexts.join(' | ')).not.toMatch(/1 月[^|]*10 回合|10 回合[^|]*活跃/);
    expect(landscapePngTexts.join(' | ')).toContain('2 回合');

    api.getYearReview.mockResolvedValueOnce(parityFixture);
    await act(async () => {
      root.render(<YearReviewModal onClose={vi.fn()} returnFocusRef={{ current: opener }} />);
    });
    await flush();

    // P2 #5: Execution headline does not credit top reply partner alone for every bot's tool calls
    const execSpreadText = container.querySelector('[data-yr-spread="execution"]')?.textContent || '';
    expect(execSpreadText).not.toContain('小八 为你动手执行了');

    await act(async () => {
      container.querySelector('button[data-yr-tab="atlas"]').click();
    });

    const atlasSpread = container.querySelector('[data-yr-spread="atlas"]');
    const interactiveText = atlasSpread?.textContent || '';

    // Every statistic drawn into the PNG (Office 4 份, Wiki 12 篇, 技能进化 3 次, 时隔 45 天) is visible in the Atlas view
    expect(interactiveText).toContain('Office 附件 4 份');
    expect(interactiveText).toContain('12 篇长期记忆');
    expect(interactiveText).toContain('技能进化 3 次');
    expect(interactiveText).toContain('45 天');
    expect(interactiveText).not.toContain('10 回合');
    expect(interactiveText).toContain('2 回合');

    // Enter export preview in both landscape & portrait and verify exact figure parity with PNG texts
    await act(async () => {
      container.querySelector('button[data-action="toggle-atlas-export"]').click();
    });
    const previewLandscapeText = atlasSpread?.textContent || '';
    ['Office 附件 4 份', '12 篇长期记忆', '技能进化 3 次', '45 天', '2 回合'].forEach((needle) => {
      expect(landscapePngTexts.join('\n')).toContain(needle);
      expect(previewLandscapeText).toContain(needle);
    });

    await act(async () => {
      container.querySelector('button[data-action="toggle-atlas-orientation"]').click();
    });
    const previewPortraitText = atlasSpread?.textContent || '';
    ['Office 附件 4 份', '12 篇长期记忆', '技能进化 3 次', '45 天', '2 回合'].forEach((needle) => {
      expect(portraitPngTexts.join('\n')).toContain(needle);
      expect(previewPortraitText).toContain(needle);
    });
  });

  it('starts muted under prefers-reduced-motion: reduce, then honors explicit unmute for both the unmute cue and subsequent page turns', async () => {
    const originalMatchMedia = window.matchMedia;
    const originalAudioContext = window.AudioContext;

    let audioCtxInstances = 0;
    let oscStarts = 0;
    class FakeAudioContext {
      constructor() {
        audioCtxInstances += 1;
        this.state = 'suspended';
        this.currentTime = 0;
        this.sampleRate = 44100;
        this.destination = {};
      }

      resume() {
        this.state = 'running';
        return Promise.resolve();
      }

      close() {
        this.state = 'closed';
        return Promise.resolve();
      }

      createBuffer(ch, len) {
        return { numberOfChannels: ch, getChannelData: () => new Float32Array(len) };
      }

      createConvolver() {
        return { buffer: null, connect: () => {} };
      }

      createDynamicsCompressor() {
        return {
          threshold: { value: 0 },
          ratio: { value: 1 },
          knee: { value: 0 },
          connect: () => {},
        };
      }

      createGain() {
        return {
          gain: {
            value: 1,
            setValueAtTime: () => {},
            linearRampToValueAtTime: () => {},
            exponentialRampToValueAtTime: () => {},
            setTargetAtTime: () => {},
            cancelScheduledValues: () => {},
          },
          connect: () => {},
        };
      }

      createBiquadFilter() {
        return {
          type: 'lowpass',
          frequency: { value: 400, setValueAtTime: () => {}, exponentialRampToValueAtTime: () => {} },
          Q: { value: 1 },
          connect: () => {},
        };
      }

      createStereoPanner() {
        return { pan: { value: 0 }, connect: () => {} };
      }

      createOscillator() {
        return {
          type: 'sine',
          frequency: { value: 440, setValueAtTime: () => {}, exponentialRampToValueAtTime: () => {} },
          connect: () => {},
          start: () => { oscStarts += 1; },
          stop: () => {},
          disconnect: () => {},
        };
      }

      createBufferSource() {
        return {
          buffer: null,
          connect: () => {},
          start: () => {},
          stop: () => {},
          disconnect: () => {},
        };
      }
    }

    window.matchMedia = vi.fn().mockImplementation((query) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    window.AudioContext = FakeAudioContext;

    try {
      api.getYearReview.mockResolvedValueOnce(fullFixture);
      await act(async () => {
        root.render(<YearReviewModal onClose={vi.fn()} returnFocusRef={{ current: opener }} />);
      });
      await flush();

      const soundBtn = container.querySelector('button[data-action="toggle-letter-sound"]');
      expect(soundBtn?.getAttribute('aria-pressed')).toBe('false'); // starts muted (sound not pressed)

      // Turning page while muted creates no AudioContext and plays nothing
      await act(async () => {
        container.querySelector('button[data-yr-tab="days"]').click();
      });
      expect(audioCtxInstances).toBe(0);
      expect(oscStarts).toBe(0);

      // Explicitly unmuting under reduced motion unlocks AudioContext and plays the unmute cue
      await act(async () => {
        soundBtn.click();
      });
      expect(soundBtn?.getAttribute('aria-pressed')).toBe('true');
      expect(audioCtxInstances).toBe(1);
      const afterUnmuteOscStarts = oscStarts;
      expect(afterUnmuteOscStarts).toBeGreaterThan(0);

      // Turning to the next chapter under reduced motion now plays turn audio
      await act(async () => {
        container.querySelector('button[data-yr-tab="rhythm"]').click();
      });
      expect(oscStarts).toBeGreaterThan(afterUnmuteOscStarts);
    } finally {
      window.matchMedia = originalMatchMedia;
      window.AudioContext = originalAudioContext;
    }
  });

  it('wires Nowledge-style flowing strokes, interactive Sankey ribbon selection, and Atlas reading traces', async () => {
    const richWithJourney = {
      ...fullFixture,
      revisit: {
        label: '年度架构演进',
        gap_days: 99,
        start_day: 40,
        end_day: 139,
        start_date: '2026-02-10',
        end_date: '2026-05-20',
        before_title: '起草架构基线与多端接口契约',
        after_title: '压测网关连接池与同步回归',
        active_days: [40, 68, 74, 139, 196, 251, 288, 316],
      },
      journey: [
        { date: '02/10', day: 40, title: '起草架构基线与接口契约', project: '年度架构演进' },
        { date: '05/20', day: 139, title: '压测网关连接池与多端回归', project: '年度架构演进' },
        { date: '11/15', day: 318, title: '完成 Q4 财报自动化核对交付', project: 'Q4 财报自动化' },
      ],
      cross_month_links: 2,
    };

    api.getYearReview.mockResolvedValueOnce(richWithJourney);
    await act(async () => {
      root.render(<YearReviewModal onClose={vi.fn()} returnFocusRef={{ current: opener }} />);
    });
    await flush();

    // 1. Cover envelope choreographs sealed-flap fold + top-flap unseal + rising letter sheet
    expect(container.querySelector('.cc-yr-env-sealed-flap')).toBeTruthy();
    expect(container.querySelector('.cc-yr-env-topflap')).toBeTruthy();

    // 2. Ring, Revisit, and Chain render pathLength="1" flowing ink traces
    expect(container.querySelector('[data-yr-spread="ring"] .cc-yr-orbit-stroke[pathLength="1"]')).toBeTruthy();
    expect(container.querySelector('[data-yr-spread="revisit"] .cc-yr-trace-gap[pathLength="1"]')).toBeTruthy();
    expect(container.querySelector('[data-yr-spread="chain"] .cc-yr-live-stroke[pathLength="1"]')).toBeTruthy();

    // 3. Execution Sankey streams render flowing courier paths AND clicking ribbon #1 selects that lane
    await act(async () => {
      container.querySelector('button[data-yr-tab="execution"]').click();
    });
    const execSpread = container.querySelector('[data-yr-spread="execution"]');
    expect(execSpread.querySelectorAll('.cc-yr-flow-stream[pathLength="1"]').length).toBeGreaterThan(0);
    const secondRibbon = execSpread.querySelector('[data-sankey-lane="1"]');
    expect(secondRibbon).toBeTruthy();
    await act(async () => {
      secondRibbon.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const laneButtons = execSpread.querySelectorAll('.cc-yr-lane-row');
    expect(laneButtons[1]?.getAttribute('aria-pressed')).toBe('true');

    // 4. Annual Atlas renders live strokes on miniature engravings and toggles .is-reading on focus/blur
    await act(async () => {
      container.querySelector('button[data-yr-tab="atlas"]').click();
    });
    const atlasSpread = container.querySelector('[data-yr-spread="atlas"]');
    expect(atlasSpread.querySelectorAll('.cc-yr-live-stroke[pathLength="1"]').length).toBeGreaterThanOrEqual(3);
    const execTile = atlasSpread.querySelector('button[data-atlas-jump="execution"]');
    expect(execTile.classList.contains('is-reading')).toBe(false);
    await act(async () => {
      execTile.focus();
    });
    expect(execTile.classList.contains('is-reading')).toBe(true);
    await act(async () => {
      execTile.blur();
    });
    expect(execTile.classList.contains('is-reading')).toBe(false);
  });

  it('keeps the cover envelope letter window unclipped at rest while masking only during extraction', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/css/year-review.css'), 'utf8');
    const [baseCss, motionCss = ''] = css.split('@media (prefers-reduced-motion: no-preference)');

    const baseWindowMatch = baseCss.match(/\.cc-yr-env-letter-window\s*\{([^}]+)\}/);
    expect(baseWindowMatch).toBeTruthy();
    expect(baseWindowMatch[1]).not.toMatch(/clip-path:\s*polygon\(/);

    const activeWindowMatch = motionCss.match(/\.cc-yr-spread\.is-active\s+\.cc-yr-env-letter-window\s*\{([^}]+)\}/);
    expect(activeWindowMatch).toBeTruthy();
    const animDecl = activeWindowMatch[1].match(/animation:\s*([^;]+);/);
    expect(animDecl).toBeTruthy();
    expect(animDecl[1]).not.toMatch(/\b(forwards|both)\b/);
  });

  it('uses userSpaceOnUse coordinates matching the journey span for the horizontal chain register gradient', async () => {
    const richWithJourney = {
      ...fullFixture,
      journey: [
        { date: '02/10', day: 40, title: '起草架构基线与接口契约', project: '年度架构演进' },
        { date: '05/20', day: 139, title: '压测网关连接池与多端回归', project: '年度架构演进' },
        { date: '11/15', day: 318, title: '完成 Q4 财报自动化核对交付', project: 'Q4 财报自动化' },
      ],
      cross_month_links: 2,
    };

    api.getYearReview.mockResolvedValueOnce(richWithJourney);
    await act(async () => {
      root.render(<YearReviewModal onClose={vi.fn()} returnFocusRef={{ current: opener }} />);
    });
    await flush();

    const chainSvg = container.querySelector('[data-yr-spread="chain"] svg.cc-yr-chain-svg');
    const highlightLine = chainSvg?.querySelector('.cc-yr-chain-register line.cc-yr-rule-draw');
    expect(highlightLine).toBeTruthy();
    expect(highlightLine.getAttribute('y1')).toBe(highlightLine.getAttribute('y2'));

    const strokeAttr = highlightLine.getAttribute('stroke') || '';
    const gradIdMatch = strokeAttr.match(/^url\(#([^)]+)\)$/);
    expect(gradIdMatch).toBeTruthy();
    const grad = chainSvg.querySelector(`#${gradIdMatch[1]}`);
    expect(grad).toBeTruthy();
    expect(grad.getAttribute('gradientUnits')).toBe('userSpaceOnUse');

    const lineX1 = Number(highlightLine.getAttribute('x1'));
    const lineX2 = Number(highlightLine.getAttribute('x2'));
    expect(Number(grad.getAttribute('x1'))).toBeCloseTo(lineX1, 3);
    expect(Number(grad.getAttribute('x2'))).toBeCloseTo(lineX2, 3);
    expect(Number(grad.getAttribute('x2'))).toBeGreaterThan(Number(grad.getAttribute('x1')));
  });

  it('restarts Atlas ink-point pulses with a reading-only animation instead of reusing an entrance animation', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/css/year-review.css'), 'utf8');

    expect(css).not.toMatch(/\.cc-yr-spread\.is-active\s+\.cc-yr-ink-point\s*\{/);

    const nonAtlasMatch = css.match(
      /\.cc-yr-spread\.is-active:not\(\[data-yr-spread="atlas"\]\)\s+\.cc-yr-ink-point\s*\{([^}]+)\}/,
    );
    expect(nonAtlasMatch).toBeTruthy();
    const entranceName = nonAtlasMatch[1].match(/animation:\s*([\w-]+)/)?.[1];
    expect(entranceName).toBeTruthy();

    const readingMatch = css.match(
      /\.cc-yr-spread\.is-active\s+\.cc-yr-atlas-tile\.is-reading\s+\.cc-yr-ink-point\s*\{([^}]+)\}/,
    );
    expect(readingMatch).toBeTruthy();
    const readingName = readingMatch[1].match(/animation:\s*([\w-]+)/)?.[1];
    expect(readingName).toBeTruthy();
    expect(readingName).not.toBe(entranceName);
    expect(css).toContain(`@keyframes ${readingName}`);
  });

  it('fades ring and revisit SVG strands and ticks toward their underlying opacity attributes', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/css/year-review.css'), 'utf8');

    const cellFadeBlock = css.match(/@keyframes\s+yr-cell-fade\s*\{([\s\S]*?\})\s*\}/)?.[1] || '';
    expect(cellFadeBlock).toMatch(/from\s*\{\s*opacity:\s*0;?\s*\}/);
    expect(cellFadeBlock).not.toMatch(/\b(to|100%)\s*\{/);

    const strandRule = css.match(/\.cc-yr-spread\.is-active\s+\.cc-yr-ring-strand\s*\{([^}]+)\}/)?.[1] || '';
    const tickRule = css.match(/\.cc-yr-spread\.is-active\s+\.cc-yr-ring-tick\s*\{([^}]+)\}/)?.[1] || '';
    expect(strandRule).toMatch(/animation:[^;]*\bbackwards\b/);
    expect(strandRule).not.toMatch(/\b(both|forwards)\b/);
    expect(tickRule).toMatch(/animation:[^;]*\bbackwards\b/);
    expect(tickRule).not.toMatch(/\b(both|forwards)\b/);
  });

  it('releases Atlas tile entrance animations and matches paper settle angles so intaglio sibling dimming and hover lift work under normal motion', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/css/year-review.css'), 'utf8');

    const atlasTileAnim = css.match(/\.cc-yr-spread\.is-active\s+\.cc-yr-atlas-tile\s*\{([^}]+)\}/)?.[1] || '';
    expect(atlasTileAnim).toMatch(/animation:[^;]*\byr-open-leaf\b[^;]*\bbackwards\b/);
    expect(atlasTileAnim).not.toMatch(/\b(both|forwards)\b/);

    const backingBaseAngle = css.match(/\.cc-yr-backing-leaf\s*\{[^}]*transform:\s*rotate\(([^)]+)\)/)?.[1];
    const backingSettleTo = css.match(/@keyframes\s+yr-paper-settle\s*\{[\s\S]*?to\s*\{[^}]*rotate\(([^)]+)\)/)?.[1];
    expect(backingBaseAngle).toBeTruthy();
    expect(backingSettleTo).toBe(backingBaseAngle);

    const paperBaseAngle = css.match(/\.cc-yr-paper-leaf\s*\{[^}]*transform:\s*rotate\(([^)]+)\)/)?.[1];
    const paperGlideTo = css.match(/@keyframes\s+yr-paper-glide\s*\{[\s\S]*?to\s*\{[^}]*rotate\(([^)]+)\)/)?.[1];
    expect(paperBaseAngle).toBeTruthy();
    expect(paperGlideTo).toBe(paperBaseAngle);
  });

  it('renders zero Chinese characters inside any monospace-styled element across full and legacy payloads and leaves zero dead CSS classes', async () => {
    const css = readFileSync(resolve(process.cwd(), 'src/css/year-review.css'), 'utf8');
    const modalJsx = readFileSync(resolve(process.cwd(), 'src/views/year-review-modal.jsx'), 'utf8');
    const inviteJsx = readFileSync(resolve(process.cwd(), 'src/widgets/year-review-invitation.jsx'), 'utf8');
    const combinedJsx = `${modalJsx}\n${inviteJsx}`;

    // 1. Every .cc-yr-* class defined in year-review.css must be referenced in JSX (zero dead styles)
    const allDefinedClasses = [...new Set([...css.matchAll(/\.(cc-yr-[\w-]+)/g)].map((m) => m[1]))];
    const unusedClasses = allDefinedClasses.filter((cls) => !combinedJsx.includes(cls));
    expect(unusedClasses).toEqual([]);

    // 2. Collect every selector block in year-review.css that sets font-family: var(--yr-font-mono)
    const monoClasses = new Set();
    const ruleRegex = /([^{}@]+)\{([^{}]+)\}/g;
    let match = ruleRegex.exec(css);
    while (match) {
      const [, selectorGroup, body] = match;
      if (/font-family:\s*var\(--yr-font-mono\)/.test(body)) {
        for (const clsMatch of selectorGroup.matchAll(/\.(cc-yr-[\w-]+)/g)) {
          monoClasses.add(clsMatch[1]);
        }
      }
      match = ruleRegex.exec(css);
    }
    expect(monoClasses.size).toBeGreaterThan(0);

    const richAllChapters = {
      ...fullFixture,
      revisit: {
        label: '年度架构演进',
        gap_days: 99,
        start_day: 40,
        end_day: 139,
        start_date: '2026-02-10',
        end_date: '2026-05-20',
        before_title: '起草架构基线与多端接口契约',
        after_title: '压测网关连接池与同步回归',
        active_days: [40, 68, 74, 139, 196, 251, 288, 316],
      },
      journey: [
        { date: '02/10', day: 40, title: '起草架构基线与接口契约', project: '年度架构演进' },
        { date: '05/20', day: 139, title: '压测网关连接池与多端回归', project: '年度架构演进' },
        { date: '11/15', day: 318, title: '完成 Q4 财报自动化核对交付', project: 'Q4 财报自动化' },
      ],
      cross_month_links: 2,
    };

    const legacyNoDaily = {
      ...fullFixture,
      daily_turns: [],
      first_active_date: '',
      last_active_date: '',
      streak_start_date: '',
      streak_end_date: '',
    };

    for (const payload of [richAllChapters, legacyNoDaily]) {
      api.getYearReview.mockResolvedValueOnce(payload);
      await act(async () => {
        root.render(<YearReviewModal year={payload === legacyNoDaily ? 2025 : 2026} onClose={vi.fn()} returnFocusRef={{ current: opener }} />);
      });
      await flush();

      const violations = [];
      for (const cls of monoClasses) {
        container.querySelectorAll(`.${cls}`).forEach((el) => {
          const text = (el.textContent || '').trim();
          if (/\p{Script=Han}/u.test(text)) {
            violations.push(`.${cls}: "${text}"`);
          }
        });
      }
      expect(violations).toEqual([]);
    }
  });

  it('co-scrolls cross-month SVG pins with single-row milestone columns across breakpoints and terminates drawn Sankey Bezier curves at each lane slot midpoint', async () => {
    const css = readFileSync(resolve(process.cwd(), 'src/css/year-review.css'), 'utf8');
    const richWithJourney = {
      ...fullFixture,
      journey: [
        { date: '02/10', day: 40, title: '起草架构基线与接口契约', project: '年度架构演进' },
        { date: '05/20', day: 139, title: '压测网关连接池与多端回归', project: '年度架构演进' },
        { date: '08/14', day: 225, title: '打通跨电脑构建缓存与回滚', project: '跨端构建流水线' },
        { date: '11/15', day: 318, title: '完成 Q4 财报自动化核对交付', project: 'Q4 财报自动化' },
      ],
      cross_month_links: 3,
    };

    api.getYearReview.mockResolvedValueOnce(richWithJourney);
    await act(async () => {
      root.render(<YearReviewModal onClose={vi.fn()} returnFocusRef={{ current: opener }} />);
    });
    await flush();

    // 1. Cross-month chain wraps both SVG and stops inside a shared co-scrolling .cc-yr-chain-track
    // and never overrides .cc-yr-chain-stops to 2-col or 1-col grids at narrow breakpoints.
    const chainSpread = container.querySelector('[data-yr-spread="chain"]');
    const chainScroll = chainSpread?.querySelector('.cc-yr-chain-track-scroll');
    const chainTrack = chainScroll?.querySelector('.cc-yr-chain-track');
    expect(chainTrack).toBeTruthy();
    expect(chainTrack.style.getPropertyValue('--stop-count')).toBe('4');

    const chainSvg = chainTrack.querySelector('svg.cc-yr-chain-svg');
    const chainStopsWrap = chainTrack.querySelector('.cc-yr-chain-stops');
    const stopNodes = Array.from(chainStopsWrap?.querySelectorAll('.cc-yr-chain-stop') || []);
    expect(chainSvg).toBeTruthy();
    expect(stopNodes.length).toBe(4);

    const [,, vbWStr] = (chainSvg.getAttribute('viewBox') || '').split(/\s+/);
    const viewWidth = Number(vbWStr);
    const stationRipples = Array.from(chainSvg.querySelectorAll('circle.cc-yr-pin-ripple'));
    expect(stationRipples.length).toBe(stopNodes.length);
    stationRipples.forEach((pin, idx) => {
      const cx = Number(pin.getAttribute('cx'));
      expect(cx / viewWidth).toBeCloseTo((idx + 0.5) / stopNodes.length, 4);
    });
    const firstArchPaths = chainSvg.querySelector('.cc-yr-flow-reveal')?.querySelectorAll('path') || [];
    expect(firstArchPaths.length).toBeGreaterThanOrEqual(48);

    const chainStopsDecls = [...css.matchAll(/\.cc-yr-chain-stops\s*\{([^}]+)\}/g)].map((m) => m[1]);
    expect(chainStopsDecls.length).toBe(1);
    expect(chainStopsDecls[0]).toMatch(/grid-template-columns:\s*repeat\(var\(--stop-count/);
    expect(css).toMatch(/\.cc-yr-chain-track-scroll\s*\{[^}]*overflow-x:\s*auto/);
    expect(css).toMatch(/\.cc-yr-chain-track\s*\{[^}]*min-width:\s*calc\(var\(--stop-count/);

    // 2. Execution Sankey: parse actual drawn Bezier path terminal coordinates at x = viewWidth
    // and verify they land at the midpoint of each equal-height lane row slot.
    const execSpread = container.querySelector('[data-yr-spread="execution"]');
    const sankeyStage = execSpread?.querySelector('.cc-yr-sankey-stage');
    const sankeySvg = sankeyStage?.querySelector('svg.cc-yr-sankey-svg');
    const laneButtons = Array.from(sankeyStage?.querySelectorAll('.cc-yr-lane-list .cc-yr-lane-row') || []);
    const sankeyBands = Array.from(sankeySvg?.querySelectorAll('[data-sankey-lane]') || []);

    expect(laneButtons.length).toBe(5);
    expect(sankeyBands.length).toBe(laneButtons.length);
    expect(sankeyStage.style.getPropertyValue('--lane-count')).toBe(String(laneButtons.length));
    expect(sankeySvg.getAttribute('preserveAspectRatio')).toBe('none');

    const [, , sankeyWStr, sankeyHStr] = (sankeySvg.getAttribute('viewBox') || '').split(/\s+/);
    const sankeyW = Number(sankeyWStr);
    const sankeyH = Number(sankeyHStr);

    sankeyBands.forEach((band, idx) => {
      const expectedSlotMidY = ((idx + 0.5) / laneButtons.length) * sankeyH;
      const areaPath = band.querySelector('path');
      const areaFill = areaPath?.getAttribute('fill') || '';
      const gradMatch = areaFill.match(/^url\(#([^)]+)\)$/);
      expect(gradMatch).toBeTruthy();
      expect(sankeySvg.querySelector(`#${gradMatch[1]}`)?.querySelectorAll('stop').length).toBeGreaterThanOrEqual(5);

      const areaD = areaPath?.getAttribute('d') || '';
      const rightEdgeMatch = areaD.match(new RegExp(`\\s${sankeyW}\\s+([\\d.]+)\\s+L${sankeyW}\\s+([\\d.]+)`));
      expect(rightEdgeMatch).toBeTruthy();
      const yTop = Number(rightEdgeMatch[1]);
      const yBottom = Number(rightEdgeMatch[2]);
      expect(yBottom).toBeGreaterThan(yTop);
      expect((yTop + yBottom) / 2).toBeCloseTo(expectedSlotMidY, 1);

      const streams = Array.from(band.querySelectorAll('.cc-yr-flow-stream[pathLength="1"]'));
      expect(streams.length).toBeGreaterThanOrEqual(2);
      const leadD = streams[0].getAttribute('d') || '';
      const leadEndMatch = leadD.match(/([\d.]+)\s+([\d.]+)$/);
      expect(leadEndMatch).toBeTruthy();
      expect(Number(leadEndMatch[1])).toBeCloseTo(sankeyW, 2);
      expect(Number(leadEndMatch[2])).toBeCloseTo(expectedSlotMidY, 1);
    });
  });
});
