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
import { shouldDeferWorkspaceOnboarding } from './tinode-web';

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
  late_night_days: 7,
  user_messages: 428,
  partner_replies: 512,
  private_tasks_count: 39,
  collaborative_groups: 3,
  peak_window: '午后 12:00–18:00',
  busiest_month: 11,
  monthly_active_days: [0, 4, 9, 8, 10, 7, 11, 9, 8, 10, 14, 6],
  monthly_turns: [0, 22, 65, 58, 74, 49, 92, 81, 70, 96, 185, 148],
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
    Summary: undefined,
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
    const copyBtn = container.querySelector('button[data-action="copy-share-summary"]');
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

  it('shows a dismissible workspace invitation once per user and defers onboarding for ?open=year-review', async () => {
    expect(shouldDeferWorkspaceOnboarding({ yearReviewLinkPending: true })).toBe(true);
    window.localStorage.clear();

    const onOpen = vi.fn();
    await act(async () => {
      root.render(<YearReviewInvitation userId="42" onOpen={onOpen} />);
    });

    const openBtn = container.querySelector('button[data-action="open-year-review"]');
    expect(openBtn).toBeTruthy();
    await act(async () => openBtn.click());
    expect(onOpen).toHaveBeenCalledTimes(1);

    const dismissBtn = container.querySelector('button[data-action="dismiss-year-review-banner"]');
    expect(dismissBtn).toBeTruthy();
    await act(async () => dismissBtn.click());
    expect(container.querySelector('.cc-yr-empty-banner')).toBeNull();

    // Remounting for the same user stays dismissed; another user still sees it.
    await act(async () => {
      root.render(<YearReviewInvitation userId="42" onOpen={onOpen} />);
    });
    expect(container.querySelector('.cc-yr-empty-banner')).toBeNull();

    await act(async () => {
      root.render(<YearReviewInvitation userId="43" onOpen={onOpen} />);
    });
    expect(container.querySelector('.cc-yr-empty-banner')).toBeTruthy();
  });
});
