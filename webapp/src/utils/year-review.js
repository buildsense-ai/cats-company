export const DEFAULT_YEAR_REVIEW_YEAR = 2026;

const DISMISSED_BANNER_PREFIX = 'cc_year_review_2026_banner_dismissed:';

export function yearReviewBannerStorageKey(uid) {
  const normalized = String(uid || '').trim();
  return normalized ? `${DISMISSED_BANNER_PREFIX}${normalized}` : '';
}

export function normalizeYearReview(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const monthlyActive = Array.isArray(source.monthly_active_days) && source.monthly_active_days.length === 12
    ? source.monthly_active_days.map((v) => Math.max(0, Number(v) || 0))
    : Array(12).fill(0);
  const monthlyTurns = Array.isArray(source.monthly_turns) && source.monthly_turns.length === 12
    ? source.monthly_turns.map((v) => Math.max(0, Number(v) || 0))
    : Array(12).fill(0);

  const execution = source.execution && typeof source.execution === 'object' ? source.execution : {};
  const deliverables = source.deliverables && typeof source.deliverables === 'object' ? source.deliverables : {};
  const memory = source.memory && typeof source.memory === 'object' ? source.memory : {};
  const evolution = source.evolution && typeof source.evolution === 'object' ? source.evolution : {};
  const archetype = source.archetype && typeof source.archetype === 'object' ? source.archetype : {};

  return {
    year: Number(source.year) || DEFAULT_YEAR_REVIEW_YEAR,
    mode: source.mode === 'full' ? 'full' : 'starter',
    generatedAt: String(source.generated_at || ''),
    displayName: String(source.display_name || '').trim() || 'CatsCo 用户',
    avatarUrl: String(source.avatar_url || ''),
    joinedAt: String(source.joined_at || ''),
    companionDays: Math.max(1, Number(source.companion_days) || 1),
    activeDays: Math.max(0, Number(source.active_days) || 0),
    longestStreakDays: Math.max(0, Number(source.longest_streak_days) || 0),
    lateNightDays: Math.max(0, Number(source.late_night_days) || 0),
    userMessages: Math.max(0, Number(source.user_messages) || 0),
    partnerReplies: Math.max(0, Number(source.partner_replies) || 0),
    privateTasksCount: Math.max(0, Number(source.private_tasks_count) || 0),
    collaborativeGroups: Math.max(0, Number(source.collaborative_groups) || 0),
    peakWindow: String(source.peak_window || '').trim(),
    busiestMonth: Math.max(0, Math.min(12, Number(source.busiest_month) || 0)),
    monthlyActiveDays: monthlyActive,
    monthlyTurns,
    connectedChannels: Array.isArray(source.connected_channels)
      ? source.connected_channels.map((v) => String(v || '').trim()).filter(Boolean)
      : [],
    topPartner: source.top_partner && typeof source.top_partner === 'object'
      ? {
          uid: Number(source.top_partner.uid) || 0,
          displayName: String(source.top_partner.display_name || '').trim() || 'AI 员工',
          avatarUrl: String(source.top_partner.avatar_url || ''),
          role: String(source.top_partner.role || ''),
          turns: Math.max(0, Number(source.top_partner.turns) || 0),
          isOwned: Boolean(source.top_partner.is_owned),
        }
      : null,
    archetype: {
      id: String(archetype.id || 'new_partner'),
      title: String(archetype.title || '').trim() || '工作搭档',
      summary: String(archetype.summary || '').trim(),
    },
    partnerNote: String(source.partner_note || '').trim(),
    chapters: new Set(Array.isArray(source.chapters) ? source.chapters : []),
    execution: {
      totalToolCalls: Math.max(0, Number(execution.total_tool_calls) || 0),
      fileActions: Math.max(0, Number(execution.file_actions) || 0),
      commandActions: Math.max(0, Number(execution.command_actions) || 0),
      delegationActions: Math.max(0, Number(execution.delegation_actions) || 0),
      memoryActions: Math.max(0, Number(execution.memory_actions) || 0),
      surfaceActions: Math.max(0, Number(execution.surface_actions) || 0),
      otherActions: Math.max(0, Number(execution.other_actions) || 0),
      remoteTargetCalls: Math.max(0, Number(execution.remote_target_calls) || 0),
      authorizedDevices: Math.max(0, Number(execution.authorized_devices) || 0),
    },
    deliverables: {
      filesCount: Math.max(0, Number(deliverables.files_count) || 0),
      imagesCount: Math.max(0, Number(deliverables.images_count) || 0),
      voiceCount: Math.max(0, Number(deliverables.voice_count) || 0),
      officeRevisions: Math.max(0, Number(deliverables.office_revisions) || 0),
      annotatedReviews: Math.max(0, Number(deliverables.annotated_reviews) || 0),
      artifactTagsCount: Math.max(0, Number(deliverables.artifact_tags_count) || 0),
      projectsCount: Math.max(0, Number(deliverables.projects_count) || 0),
      projectNames: Array.isArray(deliverables.project_names)
        ? deliverables.project_names.map((v) => String(v || '').trim()).filter(Boolean)
        : [],
      taskHighlights: Array.isArray(deliverables.task_highlights)
        ? deliverables.task_highlights.map((v) => String(v || '').trim()).filter(Boolean)
        : [],
    },
    memory: {
      wikiCount: Math.max(0, Number(memory.wiki_count) || 0),
      wikiTitles: Array.isArray(memory.wiki_titles)
        ? memory.wiki_titles.map((v) => String(v || '').trim()).filter(Boolean)
        : [],
    },
    evolution: {
      ownedBotsCount: Math.max(0, Number(evolution.owned_bots_count) || 0),
      skillEvolutions: Math.max(0, Number(evolution.skill_evolutions) || 0),
      skillPublications: Math.max(0, Number(evolution.skill_publications) || 0),
    },
  };
}

export function buildExecutionBreakdown(execution) {
  if (!execution) return [];
  return [
    { id: 'files', label: '文件读写与整理', count: execution.fileActions, tone: 'emerald' },
    { id: 'commands', label: '命令运行与验证', count: execution.commandActions, tone: 'teal' },
    { id: 'delegation', label: '并行子任务协同', count: execution.delegationActions, tone: 'amber' },
    { id: 'memory', label: '历史记忆与日记回溯', count: execution.memoryActions, tone: 'blue' },
    { id: 'surface', label: '浏览器与桌面操作', count: execution.surfaceActions, tone: 'slate' },
    { id: 'other', label: '其他工具调用', count: execution.otherActions, tone: 'muted' },
  ].filter((item) => item.count > 0);
}

export function countRedactedTitles(review) {
  if (!review) return 0;
  return (
    (review.deliverables?.projectNames?.length || 0)
    + (review.deliverables?.taskHighlights?.length || 0)
    + (review.memory?.wikiTitles?.length || 0)
  );
}

// Always builds a privacy-redacted plain-text summary safe to paste publicly.
// Private project names, task titles, and Wiki titles are never included.
export function buildShareSummaryText(review) {
  const r = review?.chapters instanceof Set ? review : normalizeYearReview(review);
  const partnerName = r.topPartner?.displayName || 'AI 员工';
  if (r.mode !== 'full') {
    return [
      `CatsCo ${r.year} 年度工作总结`,
      `${r.displayName} · ${r.archetype.title}`,
      `已与 ${partnerName} 相识 ${r.companionDays} 天，新一年准备开启跨设备协同交付。`,
    ].join('\n');
  }

  const lines = [
    `CatsCo ${r.year} 年度工作总结`,
    `${r.displayName} · ${r.archetype.title}`,
    r.archetype.summary,
    `— 相识 ${r.companionDays} 天 · 并肩活跃 ${r.activeDays} 天（最长连续 ${r.longestStreakDays} 天）`,
    `— 与主力搭档「${partnerName}」协同推进 ${r.userMessages + r.partnerReplies} 个工作回合`,
  ];

  if (r.execution.totalToolCalls > 0) {
    const remotePart = r.execution.authorizedDevices > 0
      ? `，跨越 ${r.execution.authorizedDevices} 个授权环境`
      : '';
    lines.push(`— 授权执行 ${r.execution.totalToolCalls} 次真实工具操作${remotePart}`);
  }

  const deliverableParts = [];
  if (r.deliverables.filesCount > 0) deliverableParts.push(`往返文件 ${r.deliverables.filesCount} 份`);
  if (r.deliverables.officeRevisions > 0) deliverableParts.push(`本年最后在线修订 Office 附件 ${r.deliverables.officeRevisions} 份`);
  if (r.deliverables.annotatedReviews > 0) deliverableParts.push(`带批注修订 ${r.deliverables.annotatedReviews} 次`);
  if (r.deliverables.imagesCount > 0) deliverableParts.push(`视觉协作 ${r.deliverables.imagesCount} 张`);
  if (deliverableParts.length > 0) {
    lines.push(`— 交付与修订记录：${deliverableParts.join(' · ')}`);
  }

  if (r.memory.wikiCount > 0 || r.evolution.skillEvolutions > 0) {
    const parts = [];
    if (r.memory.wikiCount > 0) parts.push(`沉淀 ${r.memory.wikiCount} 篇长期记忆`);
    if (r.evolution.skillEvolutions > 0) parts.push(`完成 ${r.evolution.skillEvolutions} 次技能进化`);
    lines.push(`— ${parts.join(' · ')}`);
  }

  return lines.join('\n');
}

export function renderYearReviewPosterBlob(review) {
  const r = review?.chapters instanceof Set ? review : normalizeYearReview(review);
  const scale = 2;
  const width = 720;
  const height = 920;
  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return Promise.reject(new Error('当前浏览器不支持生成图片'));
  }
  ctx.scale(scale, scale);

  const fontSans = '"Inter", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';
  const fontMono = '"JetBrains Mono", "SFMono-Regular", Menlo, monospace';

  // Paper surface & subtle frame
  ctx.fillStyle = '#F7FAF8';
  ctx.fillRect(0, 0, width, height);

  ctx.fillStyle = '#FFFFFF';
  roundRect(ctx, 28, 28, width - 56, height - 56, 16);
  ctx.fill();
  ctx.strokeStyle = '#D7E3DE';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Top brand band
  ctx.fillStyle = '#1A9D7A';
  ctx.fillRect(56, 58, 28, 4);
  ctx.fillStyle = '#15231F';
  ctx.font = `600 18px ${fontSans}`;
  ctx.fillText(`CatsCo · ${r.year} 年度工作述职单`, 56, 92);

  ctx.fillStyle = '#52605B';
  ctx.font = `400 13px ${fontSans}`;
  ctx.fillText(`${r.displayName}（脱敏分享版）`, 56, 116);

  // Archetype headline
  ctx.fillStyle = '#15231F';
  ctx.font = `700 36px ${fontSans}`;
  ctx.fillText(r.archetype.title, 56, 178);

  ctx.fillStyle = '#45544F';
  ctx.font = `400 15px ${fontSans}`;
  drawWrappedText(ctx, r.partnerNote || r.archetype.summary, 56, 212, width - 112, 24, 3);

  // Divider
  drawRule(ctx, 56, 298, width - 56);

  // 4 Primary tabular stats
  const partnerName = r.topPartner?.displayName || 'AI 员工';
  const stats = [
    { value: `${r.companionDays}`, unit: '天', label: '相识同行' },
    { value: `${r.activeDays}`, unit: '天', label: '并肩活跃' },
    { value: `${r.execution.totalToolCalls}`, unit: '次', label: '授权工具执行' },
    {
      value: `${r.deliverables.filesCount + r.deliverables.officeRevisions + r.deliverables.annotatedReviews}`,
      unit: '项',
      label: '交付与修订记录',
    },
  ];
  const colW = (width - 112) / 4;
  stats.forEach((stat, idx) => {
    const x = 56 + idx * colW;
    ctx.fillStyle = '#15231F';
    ctx.font = `700 30px ${fontMono}`;
    ctx.fillText(stat.value, x, 352);
    const numW = ctx.measureText(stat.value).width;
    ctx.fillStyle = '#52605B';
    ctx.font = `500 13px ${fontSans}`;
    ctx.fillText(stat.unit, x + numW + 4, 351);
    ctx.fillStyle = '#52605B';
    ctx.font = `400 13px ${fontSans}`;
    ctx.fillText(stat.label, x, 378);
  });

  drawRule(ctx, 56, 408, width - 56);

  // 12-month rhythm chart
  ctx.fillStyle = '#15231F';
  ctx.font = `600 15px ${fontSans}`;
  ctx.fillText('全年协作节律（月活跃天数）', 56, 442);

  const maxMonth = Math.max(1, ...r.monthlyActiveDays);
  const chartTop = 470;
  const chartHeight = 110;
  const barGap = 12;
  const barWidth = (width - 112 - barGap * 11) / 12;

  r.monthlyActiveDays.forEach((days, index) => {
    const bx = 56 + index * (barWidth + barGap);
    const bh = days > 0 ? Math.max(8, Math.round((days / maxMonth) * chartHeight)) : 4;
    const by = chartTop + chartHeight - bh;
    ctx.fillStyle = days > 0
      ? (index + 1 === r.busiestMonth ? '#1A9D7A' : '#8AD3BE')
      : '#E9EFEC';
    roundRect(ctx, bx, by, barWidth, bh, 4);
    ctx.fill();

    ctx.fillStyle = '#52605B';
    ctx.font = `400 11px ${fontMono}`;
    ctx.fillText(`${index + 1}月`, bx + 4, chartTop + chartHeight + 20);
  });

  drawRule(ctx, 56, 632, width - 56);

  // Execution & partner summary
  ctx.fillStyle = '#15231F';
  ctx.font = `600 15px ${fontSans}`;
  ctx.fillText(`主力工作搭档：${partnerName}`, 56, 668);

  const breakdown = buildExecutionBreakdown(r.execution).slice(0, 4);
  if (breakdown.length > 0) {
    breakdown.forEach((item, index) => {
      const y = 706 + index * 32;
      ctx.fillStyle = '#45544F';
      ctx.font = `400 14px ${fontSans}`;
      ctx.fillText(item.label, 56, y);
      ctx.fillStyle = '#15231F';
      ctx.font = `600 14px ${fontMono}`;
      const countText = `${item.count} 次`;
      ctx.fillText(countText, width - 56 - ctx.measureText(countText).width, y);
    });
  } else {
    ctx.fillStyle = '#45544F';
    ctx.font = `400 14px ${fontSans}`;
    ctx.fillText(r.peakWindow ? `高频协作时段：${r.peakWindow}` : '随时在线接收新的工作目标', 56, 706);
  }

  // Footer
  ctx.fillStyle = '#52605B';
  ctx.font = `400 12px ${fontSans}`;
  ctx.fillText('CatsCo · 让同一个 AI 员工跨越你授权的每台电脑完成真实工作', 56, height - 56);

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('导出图片失败'));
    }, 'image/png');
  });
}

function drawRule(ctx, x1, y, x2) {
  ctx.beginPath();
  ctx.moveTo(x1, y);
  ctx.lineTo(x2, y);
  ctx.strokeStyle = '#E2ECE8';
  ctx.lineWidth = 1;
  ctx.stroke();
}

function roundRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawWrappedText(ctx, text, x, y, maxWidth, lineHeight, maxLines) {
  const chars = Array.from(String(text || ''));
  let line = '';
  let lineCount = 0;
  for (let i = 0; i < chars.length; i += 1) {
    const testLine = line + chars[i];
    if (ctx.measureText(testLine).width > maxWidth && line.length > 0) {
      lineCount += 1;
      if (lineCount >= maxLines) {
        ctx.fillText(`${line.slice(0, Math.max(1, line.length - 1))}…`, x, y);
        return;
      }
      ctx.fillText(line, x, y);
      line = chars[i];
      y += lineHeight;
    } else {
      line = testLine;
    }
  }
  if (line) {
    ctx.fillText(line, x, y);
  }
}
