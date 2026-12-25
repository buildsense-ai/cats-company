import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BookMarked,
  Check,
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
  buildExecutionBreakdown,
  buildShareSummaryText,
  countRedactedTitles,
  normalizeYearReview,
  renderYearReviewPosterBlob,
} from '../utils/year-review';
import '../css/year-review.css';

export default function YearReviewModal({
  year = DEFAULT_YEAR_REVIEW_YEAR,
  onClose,
  onStartTask,
  returnFocusRef,
}) {
  const dialogRef = useRef(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [rawReview, setRawReview] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [privacyMode, setPrivacyMode] = useState('personal'); // 'personal' | 'redacted'
  const [selectedMonth, setSelectedMonth] = useState(0);
  const [feedback, setFeedback] = useState('');
  const [exporting, setExporting] = useState(false);

  useDialogBehavior(dialogRef, { onClose, returnFocusRef, initialFocus: 'heading' });

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    api.getYearReview(year, { signal: controller.signal })
      .then((payload) => {
        if (controller.signal.aborted) return;
        setRawReview(payload);
        setSelectedMonth(0);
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
  const executionItems = useMemo(
    () => (review ? buildExecutionBreakdown(review.execution) : []),
    [review],
  );
  const redactedCount = useMemo(() => countRedactedTitles(review), [review]);
  const isRedacted = privacyMode === 'redacted';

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

  return (
    <div
      className={`cc-yr-overlay${isRedacted ? ' is-redacted' : ''}`}
      data-privacy-mode={isRedacted ? 'redacted' : 'personal'}
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        className="cc-yr-dialog"
        role="dialog"
        tabIndex={-1}
        aria-modal="true"
        aria-labelledby="year-review-dialog-title"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="cc-yr-header">
          <div className="cc-yr-header-titles">
            <h2 id="year-review-dialog-title" tabIndex={-1} className="cc-dialog-reading-focus cc-yr-title">
              {review?.year || year} 年度工作总结
            </h2>
            <p className="cc-yr-subtitle">
              {review
                ? (review.joinedAt ? `自 ${review.joinedAt} 起的工作台协作档案` : 'CatsCo 年度协作档案')
                : '正在整理本年度工作台协作记录'}
            </p>
          </div>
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
                  <Eye size={14} strokeWidth={1.8} aria-hidden="true" />
                  <span>本人完整版</span>
                </button>
                <button
                  type="button"
                  className="cc-yr-privacy-btn"
                  data-privacy-mode="redacted"
                  aria-pressed={isRedacted}
                  onClick={() => setPrivacyMode('redacted')}
                >
                  <EyeOff size={14} strokeWidth={1.8} aria-hidden="true" />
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
              <X size={18} strokeWidth={1.8} aria-hidden="true" />
            </button>
          </div>
        </header>

        <div className="cc-yr-body">
          {loading && (
            <div className="cc-yr-state-box" role="status" aria-live="polite">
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
                <RotateCcw size={15} strokeWidth={1.8} aria-hidden="true" />
                <span>重试</span>
              </button>
            </div>
          )}

          {!loading && !error && review && (
            <>
              <div className="cc-yr-lead">
                <div className="cc-yr-archetype-row">
                  <div className="cc-yr-archetype-copy">
                    <h3 className="cc-yr-archetype-title">{review.archetype.title}</h3>
                    {review.archetype.summary && (
                      <p className="cc-yr-archetype-summary">{review.archetype.summary}</p>
                    )}
                  </div>
                  {review.topPartner && (
                    <div className="cc-yr-partner-badge" aria-label={`主力工作搭档 ${review.topPartner.displayName}`}>
                      <Avatar
                        name={review.topPartner.displayName}
                        src={review.topPartner.avatarUrl}
                        size={34}
                        identityFallback
                      />
                      <div className="cc-yr-partner-meta">
                        <span className="cc-yr-partner-name">{review.topPartner.displayName}</span>
                        <span className="cc-yr-partner-turns">
                          {review.topPartner.turns > 0
                            ? `并肩响应 ${review.topPartner.turns} 回合`
                            : '工作席位已就绪'}
                        </span>
                      </div>
                    </div>
                  )}
                </div>

                {review.partnerNote && (
                  <p className="cc-yr-note">{review.partnerNote}</p>
                )}

                {review.mode === 'full' ? (
                  <div className="cc-yr-metrics-strip">
                    <div className="cc-yr-metric-cell">
                      <span className="cc-yr-metric-value">
                        {review.companionDays}
                        <span className="cc-yr-metric-unit">天</span>
                      </span>
                      <span className="cc-yr-metric-label">相识同行</span>
                    </div>
                    <div className="cc-yr-metric-cell">
                      <span className="cc-yr-metric-value">
                        {review.activeDays}
                        <span className="cc-yr-metric-unit">天</span>
                      </span>
                      <span className="cc-yr-metric-label">并肩活跃（最长连续 {review.longestStreakDays} 天）</span>
                    </div>
                    <div className="cc-yr-metric-cell">
                      <span className="cc-yr-metric-value">
                        {review.userMessages + review.partnerReplies}
                        <span className="cc-yr-metric-unit">次</span>
                      </span>
                      <span className="cc-yr-metric-label">全年协作往返</span>
                    </div>
                    <div className="cc-yr-metric-cell">
                      <span className="cc-yr-metric-value">
                        {review.execution.totalToolCalls}
                        <span className="cc-yr-metric-unit">次</span>
                      </span>
                      <span className="cc-yr-metric-label">授权工具执行</span>
                    </div>
                  </div>
                ) : (
                  <div className="cc-yr-metrics-strip is-starter">
                    <div className="cc-yr-metric-cell">
                      <span className="cc-yr-metric-value">
                        {review.companionDays}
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

              {review.chapters.has('rhythm') && (
                <section className="cc-yr-section" data-chapter="rhythm" aria-labelledby="cc-yr-rhythm-heading">
                  <div className="cc-yr-section-head">
                    <h3 id="cc-yr-rhythm-heading" className="cc-yr-section-title">全年协作节律</h3>
                    {review.busiestMonth > 0 && (
                      <span className="cc-yr-section-meta">{review.busiestMonth} 月最为忙碌</span>
                    )}
                  </div>
                  <div className="cc-yr-month-chart" role="group" aria-label="1 至 12 月活跃天数与协作回合">
                    {review.monthlyActiveDays.map((days, index) => {
                      const monthNum = index + 1;
                      const turns = review.monthlyTurns[index] || 0;
                      const heightPct = days > 0 ? Math.max(12, Math.round((days / maxMonthActive) * 100)) : 5;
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
                              style={{ height: `${heightPct}%` }}
                            />
                          </span>
                          <span className="cc-yr-month-label" aria-hidden="true">{monthNum}月</span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="cc-yr-month-readout" aria-live="polite">
                    <span className="cc-yr-month-readout-month">{activeMonth} 月</span>
                    <span>活跃 {review.monthlyActiveDays[activeMonth - 1] || 0} 天</span>
                    <span aria-hidden="true">·</span>
                    <span>共 {review.monthlyTurns[activeMonth - 1] || 0} 回合</span>
                    {(review.monthlyActiveDays[activeMonth - 1] || 0) > 0 && activeMonth === review.busiestMonth && (
                      <span className="cc-yr-month-readout-badge">全年峰值</span>
                    )}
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
                  <div className="cc-yr-rhythm-facts">
                    {review.peakWindow && <span>高频推进时段：{review.peakWindow}</span>}
                    {review.lateNightDays > 0 && <span>深夜仍在并肩推进：{review.lateNightDays} 天</span>}
                    {review.privateTasksCount > 0 && <span>独立任务会话：{review.privateTasksCount} 项</span>}
                  </div>
                </section>
              )}

              {review.chapters.has('execution') && (
                <section className="cc-yr-section" data-chapter="execution" aria-labelledby="cc-yr-exec-heading">
                  <div className="cc-yr-section-head">
                    <h3 id="cc-yr-exec-heading" className="cc-yr-section-title">授权执行印记</h3>
                    <span className="cc-yr-section-meta">
                      {review.execution.authorizedDevices > 0
                        ? `覆盖 ${review.execution.authorizedDevices} 个授权电脑环境`
                        : `累计 ${review.execution.totalToolCalls} 次动手执行`}
                    </span>
                  </div>
                  {review.execution.totalToolCalls > 0 && (
                    <div className="cc-yr-stamp-bar" aria-hidden="true">
                      {executionItems.map((item) => (
                        <div
                          key={item.id}
                          className={`cc-yr-stamp-segment tone-${item.tone}`}
                          style={{ width: `${Math.max(4, (item.count / review.execution.totalToolCalls) * 100)}%` }}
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
                        <span className="cc-yr-ledger-val">{item.count} 次</span>
                      </li>
                    ))}
                    {review.execution.remoteTargetCalls > 0 && (
                      <li className="cc-yr-ledger-row">
                        <span className="cc-yr-ledger-key">
                          <Laptop size={15} strokeWidth={1.8} aria-hidden="true" />
                          <span>跨电脑远程调度</span>
                        </span>
                        <span className="cc-yr-ledger-val">{review.execution.remoteTargetCalls} 次</span>
                      </li>
                    )}
                    {review.connectedChannels.length > 0 && (
                      <li className="cc-yr-ledger-row">
                        <span className="cc-yr-ledger-key">
                          <span>已打通外部随身入口</span>
                        </span>
                        <span className="cc-yr-ledger-val">{review.connectedChannels.join(' · ')}</span>
                      </li>
                    )}
                  </ul>
                </section>
              )}

              {review.chapters.has('deliverables') && (
                <section className="cc-yr-section" data-chapter="deliverables" aria-labelledby="cc-yr-deliv-heading">
                  <div className="cc-yr-section-head">
                    <h3 id="cc-yr-deliv-heading" className="cc-yr-section-title">交付与修订记录</h3>
                    {review.deliverables.projectsCount > 0 && (
                      <span className="cc-yr-section-meta">整理为 {review.deliverables.projectsCount} 个项目</span>
                    )}
                  </div>
                  <ul className="cc-yr-ledger-list">
                    {review.deliverables.filesCount > 0 && (
                      <li className="cc-yr-ledger-row">
                        <span className="cc-yr-ledger-key">往返交付文件与文档</span>
                        <span className="cc-yr-ledger-val">{review.deliverables.filesCount} 份</span>
                      </li>
                    )}
                    {review.deliverables.officeRevisions > 0 && (
                      <li className="cc-yr-ledger-row">
                        <span className="cc-yr-ledger-key">本年最后在线修订的 Office 附件</span>
                        <span className="cc-yr-ledger-val">{review.deliverables.officeRevisions} 份</span>
                      </li>
                    )}
                    {review.deliverables.annotatedReviews > 0 && (
                      <li className="cc-yr-ledger-row">
                        <span className="cc-yr-ledger-key">带批注精准修订</span>
                        <span className="cc-yr-ledger-val">{review.deliverables.annotatedReviews} 次</span>
                      </li>
                    )}
                    {review.deliverables.imagesCount > 0 && (
                      <li className="cc-yr-ledger-row">
                        <span className="cc-yr-ledger-key">视觉与截图协作</span>
                        <span className="cc-yr-ledger-val">{review.deliverables.imagesCount} 张</span>
                      </li>
                    )}
                    {review.deliverables.voiceCount > 0 && (
                      <li className="cc-yr-ledger-row">
                        <span className="cc-yr-ledger-key">语音交代工作</span>
                        <span className="cc-yr-ledger-val">{review.deliverables.voiceCount} 条</span>
                      </li>
                    )}
                    {review.deliverables.artifactTagsCount > 0 && (
                      <li className="cc-yr-ledger-row">
                        <span className="cc-yr-ledger-key">已归档标签云端作品</span>
                        <span className="cc-yr-ledger-val">{review.deliverables.artifactTagsCount} 件</span>
                      </li>
                    )}
                  </ul>

                  {!isRedacted && (review.deliverables.projectNames.length > 0 || review.deliverables.taskHighlights.length > 0) && (
                    <div className="cc-yr-tag-group" aria-label="本年度代表项目与任务">
                      {review.deliverables.projectNames.map((name) => (
                        <span key={`proj-${name}`} className="cc-yr-tag">
                          <FolderKanban size={13} strokeWidth={1.8} aria-hidden="true" />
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

                  {isRedacted && (
                    <div className="cc-yr-redacted-notice">
                      <ShieldCheck size={15} strokeWidth={1.8} aria-hidden="true" />
                      <span>
                        {redactedCount > 0
                          ? `已隐去 ${redactedCount} 项私密项目、任务与记忆标题，背后工作台已完全遮蔽，当前页面可安全截图或分享。`
                          : '背后工作台已完全遮蔽，当前页面可安全截图或分享。'}
                      </span>
                    </div>
                  )}
                </section>
              )}

              {review.chapters.has('memory') && (
                <section className="cc-yr-section" data-chapter="memory" aria-labelledby="cc-yr-mem-heading">
                  <div className="cc-yr-section-head">
                    <h3 id="cc-yr-mem-heading" className="cc-yr-section-title">长期工作记忆</h3>
                    {review.memory.wikiCount > 0 && (
                      <span className="cc-yr-section-meta">沉淀 {review.memory.wikiCount} 篇知识记忆</span>
                    )}
                  </div>
                  <ul className="cc-yr-ledger-list">
                    {review.memory.wikiCount > 0 && (
                      <li className="cc-yr-ledger-row">
                        <span className="cc-yr-ledger-key">已归档长期记忆条目</span>
                        <span className="cc-yr-ledger-val">{review.memory.wikiCount} 篇</span>
                      </li>
                    )}
                    {review.execution.memoryActions > 0 && (
                      <li className="cc-yr-ledger-row">
                        <span className="cc-yr-ledger-key">任务中唤醒过往记忆与日记</span>
                        <span className="cc-yr-ledger-val">{review.execution.memoryActions} 次</span>
                      </li>
                    )}
                  </ul>
                  {!isRedacted && review.memory.wikiTitles.length > 0 && (
                    <div className="cc-yr-tag-group" aria-label="代表记忆条目">
                      {review.memory.wikiTitles.map((title) => (
                        <span key={`wiki-${title}`} className="cc-yr-tag">
                          <BookMarked size={13} strokeWidth={1.8} aria-hidden="true" />
                          <span className="cc-yr-tag-text">{title}</span>
                        </span>
                      ))}
                    </div>
                  )}
                </section>
              )}

              {review.chapters.has('evolution') && (
                <section className="cc-yr-section" data-chapter="evolution" aria-labelledby="cc-yr-evo-heading">
                  <div className="cc-yr-section-head">
                    <h3 id="cc-yr-evo-heading" className="cc-yr-section-title">能力进化与团队协同</h3>
                  </div>
                  <ul className="cc-yr-ledger-list">
                    {review.evolution.ownedBotsCount > 0 && (
                      <li className="cc-yr-ledger-row">
                        <span className="cc-yr-ledger-key">名下管理的专属 AI 员工</span>
                        <span className="cc-yr-ledger-val">{review.evolution.ownedBotsCount} 位</span>
                      </li>
                    )}
                    {review.evolution.skillEvolutions > 0 && (
                      <li className="cc-yr-ledger-row">
                        <span className="cc-yr-ledger-key">从真实工作中沉淀/更新技能</span>
                        <span className="cc-yr-ledger-val">{review.evolution.skillEvolutions} 次</span>
                      </li>
                    )}
                    {review.evolution.skillPublications > 0 && (
                      <li className="cc-yr-ledger-row">
                        <span className="cc-yr-ledger-key">向 SkillHub 提交共享能力</span>
                        <span className="cc-yr-ledger-val">{review.evolution.skillPublications} 项</span>
                      </li>
                    )}
                    {review.collaborativeGroups > 0 && (
                      <li className="cc-yr-ledger-row">
                        <span className="cc-yr-ledger-key">参与多人与多员工协作群组</span>
                        <span className="cc-yr-ledger-val">{review.collaborativeGroups} 个</span>
                      </li>
                    )}
                  </ul>
                </section>
              )}
            </>
          )}
        </div>

        {!loading && !error && review && (
          <footer className="cc-yr-footer">
            <div className="cc-yr-footer-status" role="status" aria-live="polite">
              {feedback && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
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
                  <ArrowRight size={15} strokeWidth={1.8} aria-hidden="true" />
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="cc-yr-btn-secondary"
                    data-action="copy-share-summary"
                    onClick={handleCopySummary}
                  >
                    <Copy size={15} strokeWidth={1.8} aria-hidden="true" />
                    <span>复制分享摘要</span>
                  </button>
                  <button
                    type="button"
                    className="cc-yr-btn-primary"
                    data-action="export-share-poster"
                    disabled={exporting}
                    onClick={handleExportPoster}
                  >
                    <Download size={15} strokeWidth={1.8} aria-hidden="true" />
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
