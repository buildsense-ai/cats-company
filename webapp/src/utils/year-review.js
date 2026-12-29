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

export function archetypeSealChars(archetypeId) {
  switch (archetypeId) {
    case 'cross_device_commander':
      return ['跨端', '统御'];
    case 'skill_architect':
      return ['百炼', '成技'];
    case 'deliverable_builder':
      return ['造物', '成章'];
    case 'memory_curator':
      return ['博闻', '长忆'];
    case 'execution_director':
      return ['运筹', '落子'];
    case 'steady_collaborator':
      return ['朝夕', '默契'];
    default:
      return ['初见', '偕行'];
  }
}

export function buildYearReviewActs(review) {
  if (!review || review.mode !== 'full') {
    return [{ id: 'cover', label: '序章' }];
  }
  const acts = [{ id: 'cover', label: '序章' }];
  if (review.chapters.has('rhythm')) {
    acts.push({ id: 'rhythm', label: '节律' });
  }
  if (review.chapters.has('execution')) {
    acts.push({ id: 'execution', label: '执行' });
  }
  if (
    review.chapters.has('deliverables')
    || review.chapters.has('memory')
    || review.chapters.has('evolution')
  ) {
    acts.push({ id: 'archive', label: '馆藏' });
  }
  acts.push({ id: 'colophon', label: '封底' });
  return acts;
}

export function buildMonthlyHorizonGeometry(monthlyActiveDays, width = 624, height = 112) {
  const values = Array.isArray(monthlyActiveDays) && monthlyActiveDays.length === 12
    ? monthlyActiveDays
    : Array(12).fill(0);
  const maxVal = Math.max(1, ...values);
  const padX = width / 24;
  const stepX = (width - padX * 2) / 11;
  const topPad = 14;
  const bottomY = height - 8;
  const usableH = bottomY - topPad;

  const points = values.map((days, index) => {
    const ratio = days > 0 ? Math.max(0.08, days / maxVal) : 0;
    return {
      x: Number((padX + index * stepX).toFixed(2)),
      y: Number((bottomY - ratio * usableH).toFixed(2)),
      days,
      month: index + 1,
    };
  });

  if (points.length === 0) {
    return { linePath: '', areaPath: '', points: [], bottomY };
  }

  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    const cp1x = Number((p1.x + (p2.x - p0.x) / 6).toFixed(2));
    const cp1y = Number(Math.min(bottomY, Math.max(topPad - 4, p1.y + (p2.y - p0.y) / 6)).toFixed(2));
    const cp2x = Number((p2.x - (p3.x - p1.x) / 6).toFixed(2));
    const cp2y = Number(Math.min(bottomY, Math.max(topPad - 4, p2.y - (p3.y - p1.y) / 6)).toFixed(2));
    d += ` C ${cp1x} ${cp1y}, ${cp2x} ${cp2y}, ${p2.x} ${p2.y}`;
  }

  const areaPath = `${d} L ${points[points.length - 1].x} ${bottomY} L ${points[0].x} ${bottomY} Z`;
  return { linePath: d, areaPath, points, bottomY };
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
    `- 相识 ${r.companionDays} 天 · 并肩活跃 ${r.activeDays} 天（最长连续 ${r.longestStreakDays} 天）`,
    `- 与主力搭档「${partnerName}」协同推进 ${r.userMessages + r.partnerReplies} 个工作回合`,
  ];

  if (r.execution.totalToolCalls > 0) {
    const remotePart = r.execution.authorizedDevices > 0
      ? `，跨越 ${r.execution.authorizedDevices} 个授权环境`
      : '';
    lines.push(`- 授权执行 ${r.execution.totalToolCalls} 次真实工具操作${remotePart}`);
  }

  const deliverableParts = [];
  if (r.deliverables.filesCount > 0) deliverableParts.push(`往返文件 ${r.deliverables.filesCount} 份`);
  if (r.deliverables.officeRevisions > 0) deliverableParts.push(`本年最后在线修订 Office 附件 ${r.deliverables.officeRevisions} 份`);
  if (r.deliverables.annotatedReviews > 0) deliverableParts.push(`带批注修订 ${r.deliverables.annotatedReviews} 次`);
  if (r.deliverables.imagesCount > 0) deliverableParts.push(`视觉协作 ${r.deliverables.imagesCount} 张`);
  if (deliverableParts.length > 0) {
    lines.push(`- 交付与修订记录：${deliverableParts.join(' · ')}`);
  }

  if (r.memory.wikiCount > 0 || r.evolution.skillEvolutions > 0) {
    const parts = [];
    if (r.memory.wikiCount > 0) parts.push(`沉淀 ${r.memory.wikiCount} 篇长期记忆`);
    if (r.evolution.skillEvolutions > 0) parts.push(`完成 ${r.evolution.skillEvolutions} 次技能进化`);
    lines.push(`- ${parts.join(' · ')}`);
  }

  return lines.join('\n');
}

export function resolveYearReviewPosterPalette(rootEl) {
  const el = rootEl === undefined
    ? (typeof document !== 'undefined' ? document.documentElement : null)
    : rootEl;
  const theme = el?.getAttribute?.('data-theme') || 'light';
  const liquidVariant = el?.getAttribute?.('data-liquid-variant') || '';
  const tideMode = el?.getAttribute?.('data-tide') || '';

  if (theme === 'dark') {
    return {
      themeId: 'dark',
      isDark: true,
      useSerifDisplay: false,
      surface: '#232325',
      surfaceGlow: 'rgba(41, 188, 149, 0.12)',
      surfaceInset: '#2A2A2D',
      ink: '#ECECEC',
      inkSecondary: '#B8B8BC',
      inkMuted: '#9A9AA0',
      border: '#3A3A3E',
      borderSubtle: '#2F2F33',
      accent: '#29bc95',
      accentText: '#7BE0C1',
      accentSoft: 'rgba(41, 188, 149, 0.15)',
      secondaryAccent: '#52A896',
      barMuted: '#323236',
      barActive: '#218C70',
    };
  }

  if (theme === 'liquid' && liquidVariant === 'green') {
    return {
      themeId: 'liquid-green',
      isDark: true,
      useSerifDisplay: false,
      surface: '#1A1C1D',
      surfaceGlow: 'rgba(41, 188, 149, 0.15)',
      surfaceInset: '#222626',
      ink: '#F2F5F3',
      inkSecondary: '#C7D1CD',
      inkMuted: '#A0B2AA',
      border: 'rgba(198, 240, 228, 0.22)',
      borderSubtle: 'rgba(184, 229, 216, 0.12)',
      accent: '#29bc95',
      accentText: '#7BE0C1',
      accentSoft: 'rgba(41, 188, 149, 0.15)',
      secondaryAccent: '#5ECFB1',
      barMuted: '#27302E',
      barActive: '#208A6E',
    };
  }

  if (theme === 'liquid') {
    return {
      themeId: 'liquid',
      isDark: false,
      useSerifDisplay: false,
      surface: '#F7F9FE',
      surfaceGlow: 'rgba(86, 98, 217, 0.11)',
      surfaceInset: '#FFFFFF',
      ink: '#111827',
      inkSecondary: '#36425B',
      inkMuted: '#4F5D75',
      border: 'rgba(86, 98, 217, 0.22)',
      borderSubtle: 'rgba(73, 86, 168, 0.12)',
      accent: '#5662d9',
      accentText: '#4652C5',
      accentSoft: 'rgba(86, 98, 217, 0.12)',
      secondaryAccent: '#7548cf',
      barMuted: '#E2E7FA',
      barActive: '#8D96EA',
    };
  }

  if (theme === 'tide') {
    if (tideMode === 'night') {
      return {
        themeId: 'tide-night',
        isDark: true,
        useSerifDisplay: true,
        surface: '#15273B',
        surfaceGlow: 'rgba(171, 217, 229, 0.13)',
        surfaceInset: '#1B3045',
        ink: '#F6F4EA',
        inkSecondary: '#D8E2EC',
        inkMuted: '#B0C1CF',
        border: '#38526B',
        borderSubtle: '#2B4257',
        accent: '#abd9e5',
        accentText: '#ABD9E5',
        accentSoft: 'rgba(171, 217, 229, 0.15)',
        secondaryAccent: '#76AFC2',
        barMuted: '#253D52',
        barActive: '#5B8FA3',
      };
    }
    const isCoolWeather = tideMode === 'rain' || tideMode === 'shower' || tideMode === 'snow';
    const tideAccent = tideMode === 'sun'
      ? '#885b19'
      : (tideMode === 'dusk' ? '#914f37' : (isCoolWeather ? '#365f76' : '#795732'));
    const tideAccentSoft = tideMode === 'sun'
      ? 'rgba(136, 91, 25, 0.14)'
      : (tideMode === 'dusk'
        ? 'rgba(145, 79, 55, 0.13)'
        : (isCoolWeather ? 'rgba(54, 95, 118, 0.12)' : 'rgba(121, 87, 50, 0.12)'));
    return {
      themeId: 'tide',
      isDark: false,
      useSerifDisplay: true,
      surface: '#FAF8F2',
      surfaceGlow: isCoolWeather ? 'rgba(169, 197, 211, 0.26)' : 'rgba(246, 234, 213, 0.55)',
      surfaceInset: '#FFFDF8',
      ink: '#39352E',
      inkSecondary: '#534E45',
      inkMuted: '#70685C',
      border: '#D9D1C2',
      borderSubtle: '#E6E0D4',
      accent: tideAccent,
      accentText: tideAccent,
      accentSoft: tideAccentSoft,
      secondaryAccent: isCoolWeather ? '#648CA3' : '#A67C52',
      barMuted: '#E6E0D3',
      barActive: isCoolWeather ? '#7B9EB2' : '#B59878',
    };
  }

  return {
    themeId: 'light',
    isDark: false,
    useSerifDisplay: false,
    surface: '#FFFFFF',
    surfaceGlow: 'rgba(41, 188, 149, 0.10)',
    surfaceInset: '#F7F7F8',
    ink: '#1F1F1F',
    inkSecondary: '#454549',
    inkMuted: '#747479',
    border: '#DEDEE2',
    borderSubtle: '#ECECEF',
    accent: '#29bc95',
    accentText: '#147C65',
    accentSoft: 'rgba(41, 188, 149, 0.13)',
    secondaryAccent: '#147C65',
    barMuted: '#ECECEF',
    barActive: '#7FD8BF',
  };
}

export function drawYearReviewPosterOnCanvas(canvas, review, { scale = 2, rootEl } = {}) {
  const r = review?.chapters instanceof Set ? review : normalizeYearReview(review);
  const p = resolveYearReviewPosterPalette(rootEl);
  const width = 720;
  const height = 1000;
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;

  ctx.save();
  ctx.scale(scale, scale);

  const fontSerif = 'Georgia, "Songti SC", "STSong", "Noto Serif SC", SimSun, serif';
  const fontSans = '"Inter Variable", "Noto Sans SC Variable", "Inter", "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif';
  const fontMono = '"JetBrains Mono Variable", "JetBrains Mono", "SFMono-Regular", Menlo, monospace';
  const fontDisplay = p.useSerifDisplay ? fontSerif : fontSans;

  // 1. Theme-matched surface & soft ambient illumination
  ctx.fillStyle = p.surface;
  ctx.fillRect(0, 0, width, height);

  const glowGrad = ctx.createRadialGradient(width - 130, 110, 20, width - 130, 110, 440);
  glowGrad.addColorStop(0, p.surfaceGlow);
  glowGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = glowGrad;
  ctx.fillRect(0, 0, width, height);

  ctx.strokeStyle = p.border;
  ctx.lineWidth = 1;
  roundRect(ctx, 26, 26, width - 52, height - 52, 18);
  ctx.stroke();

  // 2. Top CatsCo Annual Header
  ctx.fillStyle = p.accent;
  roundRect(ctx, 58, 60, 24, 3, 1.5);
  ctx.fill();

  ctx.fillStyle = p.ink;
  ctx.font = `600 14.5px ${fontDisplay}`;
  ctx.fillText(`CatsCo · ${r.year} 年度工作总结`, 58, 86);

  const astrolabeCenterX = width - 114;
  const astrolabeOuterR = 42;
  const maxBylineRight = astrolabeCenterX - astrolabeOuterR - 18; // 546px, leaving >=18px clear before x=564 ring
  const maxBylineWidth = maxBylineRight - 58;

  ctx.fillStyle = p.inkMuted;
  ctx.font = `400 12.5px ${fontSans}`;
  const partnerName = r.topPartner?.displayName || 'AI 员工';
  const bylineText = formatPosterAttributionLine(ctx, r.displayName, partnerName, maxBylineWidth);
  ctx.fillText(bylineText, 58, 108);

  // Theme-matched geometric orbital medallion top-right
  drawPosterAstrolabe(ctx, astrolabeCenterX, 132, r, p);

  // 3. Archetype Display Title + Theme-Tinted Motto Pill
  ctx.fillStyle = p.ink;
  ctx.font = `700 40px ${fontDisplay}`;
  ctx.fillText(r.archetype.title, 58, 172);

  const titleW = ctx.measureText(r.archetype.title).width;
  const motto = archetypeSealChars(r.archetype.id).join(' · ');
  drawArchetypePill(ctx, Math.min(width - 224, 58 + titleW + 16), 143, motto, p, fontSans);

  // Inset partner note box
  const quoteTop = 208;
  ctx.fillStyle = p.surfaceInset;
  roundRect(ctx, 58, quoteTop, width - 116, 92, 12);
  ctx.fill();
  ctx.strokeStyle = p.borderSubtle;
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = p.inkSecondary;
  ctx.font = `400 14px ${p.useSerifDisplay ? fontSerif : fontSans}`;
  drawWrappedText(ctx, r.partnerNote || r.archetype.summary, 78, quoteTop + 31, width - 156, 23, 3);

  drawRule(ctx, 58, 326, width - 58, p.borderSubtle);

  // 4. Four Tabular Telemetry Figures
  const deliverableTotal = r.deliverables.filesCount + r.deliverables.officeRevisions + r.deliverables.annotatedReviews;
  const stats = [
    { value: `${r.companionDays}`, unit: '天', label: '相识同行' },
    { value: `${r.activeDays}`, unit: '天', label: `并肩活跃 · 连战 ${r.longestStreakDays} 天` },
    { value: `${r.execution.totalToolCalls}`, unit: '次', label: '授权工具执行' },
    { value: `${deliverableTotal}`, unit: '项', label: '文件交付与在线修订' },
  ];
  const colW = (width - 116) / 4;
  stats.forEach((stat, idx) => {
    const x = 58 + idx * colW;
    if (idx > 0) {
      ctx.beginPath();
      ctx.moveTo(x - 12, 344);
      ctx.lineTo(x - 12, 412);
      ctx.strokeStyle = p.borderSubtle;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.fillStyle = idx === 1 ? p.accentText : p.ink;
    ctx.font = `700 31px ${fontMono}`;
    ctx.fillText(stat.value, x, 376);
    const numW = ctx.measureText(stat.value).width;
    ctx.fillStyle = p.inkMuted;
    ctx.font = `500 12.5px ${fontSans}`;
    ctx.fillText(stat.unit, x + numW + 4, 375);
    ctx.fillStyle = p.inkSecondary;
    ctx.font = `400 12px ${fontSans}`;
    ctx.fillText(stat.label, x, 402);
  });

  drawRule(ctx, 58, 432, width - 58, p.borderSubtle);

  // 5. Twelve-Month Horizon Wave & Bar Chart
  ctx.fillStyle = p.ink;
  ctx.font = `600 15px ${fontDisplay}`;
  ctx.fillText('全年十二月协作节律', 58, 464);

  if (r.busiestMonth > 0) {
    const peakLabel = `${r.busiestMonth} 月达全年峰值${r.peakWindow ? ` · ${r.peakWindow}` : ''}`;
    ctx.fillStyle = p.inkMuted;
    ctx.font = `400 12px ${fontSans}`;
    ctx.fillText(peakLabel, width - 58 - ctx.measureText(peakLabel).width, 463);
  }

  const chartX = 58;
  const chartTop = 486;
  const chartW = width - 116;
  const chartH = 124;

  [0.25, 0.5, 0.75, 1].forEach((ratio) => {
    const gy = chartTop + Math.round(chartH * ratio);
    drawRule(ctx, chartX, gy, chartX + chartW, p.borderSubtle);
  });

  const maxMonth = Math.max(1, ...r.monthlyActiveDays);
  const barGap = 14;
  const barWidth = (chartW - barGap * 11) / 12;
  const pts = r.monthlyActiveDays.map((days, index) => {
    const cx = chartX + index * (barWidth + barGap) + barWidth / 2;
    const bh = days > 0 ? Math.max(10, Math.round((days / maxMonth) * (chartH - 16))) : 3;
    return { x: cx, y: chartTop + chartH - bh, days, bh, bx: chartX + index * (barWidth + barGap) };
  });

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 0; i < pts.length - 1; i += 1) {
    const midX = (pts[i].x + pts[i + 1].x) / 2;
    ctx.bezierCurveTo(midX, pts[i].y, midX, pts[i + 1].y, pts[i + 1].x, pts[i + 1].y);
  }
  ctx.strokeStyle = p.accent;
  ctx.globalAlpha = 0.55;
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.lineTo(pts[pts.length - 1].x, chartTop + chartH);
  ctx.lineTo(pts[0].x, chartTop + chartH);
  ctx.closePath();
  const waveGrad = ctx.createLinearGradient(0, chartTop, 0, chartTop + chartH);
  waveGrad.addColorStop(0, p.accentSoft);
  waveGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.globalAlpha = 1;
  ctx.fillStyle = waveGrad;
  ctx.fill();
  ctx.restore();

  pts.forEach((pt, index) => {
    const isPeak = pt.days > 0 && index + 1 === r.busiestMonth;
    ctx.fillStyle = pt.days > 0
      ? (isPeak ? p.accent : p.barActive)
      : p.barMuted;
    roundRect(ctx, pt.bx, chartTop + chartH - pt.bh, barWidth, pt.bh, 4);
    ctx.fill();

    if (isPeak) {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y - 7, 3, 0, Math.PI * 2);
      ctx.fillStyle = p.accentText;
      ctx.fill();
    }

    ctx.fillStyle = isPeak ? p.ink : p.inkSecondary;
    ctx.font = `${isPeak ? '600' : '400'} 11px ${fontMono}`;
    const label = `${index + 1}月`;
    ctx.fillText(label, pt.x - ctx.measureText(label).width / 2, chartTop + chartH + 20);
  });

  drawRule(ctx, 58, 654, width - 58, p.borderSubtle);

  // 6. Clean Hairline Execution & Deliverables Ledger
  ctx.fillStyle = p.ink;
  ctx.font = `600 15px ${fontDisplay}`;
  const safeSectionPartner = truncateCanvasText(ctx, partnerName, 340);
  ctx.fillText(`协作与交付概览 · 主力搭档「${safeSectionPartner}」`, 58, 688);

  const catalogRows = [];
  buildExecutionBreakdown(r.execution).slice(0, 3).forEach((item) => {
    catalogRows.push({ label: item.label, value: `${item.count} 次` });
  });
  if (r.execution.authorizedDevices > 0) {
    catalogRows.push({ label: '跨授权电脑环境协同调度', value: `${r.execution.authorizedDevices} 台 / ${r.execution.remoteTargetCalls} 次` });
  } else if (r.execution.remoteTargetCalls > 0) {
    catalogRows.push({ label: '历史跨电脑远程调度', value: `${r.execution.remoteTargetCalls} 次` });
  }
  if (r.deliverables.officeRevisions > 0) {
    catalogRows.push({ label: '本年最后在线修订的 Office 附件', value: `${r.deliverables.officeRevisions} 份` });
  }
  if (r.memory.wikiCount > 0 || r.evolution.skillEvolutions > 0) {
    catalogRows.push({
      label: '沉淀长期工作记忆与技能进化',
      value: `${r.memory.wikiCount} 篇 · ${r.evolution.skillEvolutions} 次`,
    });
  }
  if (catalogRows.length === 0) {
    catalogRows.push({
      label: r.peakWindow ? `高频推进时段（${r.peakWindow}）` : '工作席位随时在线响应',
      value: `${r.userMessages + r.partnerReplies} 回合`,
    });
  }

  catalogRows.slice(0, 5).forEach((row, index) => {
    const y = 726 + index * 34;
    if (index > 0) {
      drawRule(ctx, 58, y - 21, width - 58, p.borderSubtle);
    }
    ctx.fillStyle = p.inkSecondary;
    ctx.font = `400 13.5px ${fontSans}`;
    ctx.fillText(row.label, 58, y);

    ctx.fillStyle = p.ink;
    ctx.font = `600 13.5px ${fontMono}`;
    const valW = ctx.measureText(row.value).width;
    ctx.fillText(row.value, width - 58 - valW, y);
  });

  // 7. Footer
  drawRule(ctx, 58, height - 88, width - 58, p.borderSubtle);
  ctx.fillStyle = p.inkMuted;
  ctx.font = `500 12px ${fontSans}`;
  ctx.fillText('CatsCo · 让同一个 AI 员工跨越你授权的每台电脑完成真实工作', 58, height - 58);

  const editionCode = `${r.year} SUMMARY · PRIVACY SAFE`;
  ctx.fillStyle = p.accentText;
  ctx.font = `500 10.5px ${fontMono}`;
  ctx.fillText(editionCode, width - 58 - ctx.measureText(editionCode).width, height - 58);

  ctx.restore();
  return true;
}

export function renderYearReviewPosterBlob(review) {
  const canvas = document.createElement('canvas');
  const ok = drawYearReviewPosterOnCanvas(canvas, review, { scale: 2 });
  if (!ok) {
    return Promise.reject(new Error('当前浏览器不支持生成图片'));
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('导出图片失败'));
    }, 'image/png');
  });
}

function drawPosterAstrolabe(ctx, cx, cy, r, p) {
  ctx.save();
  ctx.strokeStyle = p.border;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(cx, cy, 42, 0, Math.PI * 2);
  ctx.stroke();

  ctx.beginPath();
  ctx.setLineDash([2, 3]);
  ctx.arc(cx, cy, 31, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  const activeRatio = Math.min(1, Math.max(0.14, r.activeDays / Math.max(1, Math.min(365, r.companionDays))));
  ctx.beginPath();
  ctx.strokeStyle = p.accent;
  ctx.lineWidth = 2.6;
  ctx.lineCap = 'round';
  ctx.arc(cx, cy, 42, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * activeRatio);
  ctx.stroke();

  ctx.beginPath();
  ctx.strokeStyle = p.secondaryAccent;
  ctx.lineWidth = 2;
  const streakRatio = Math.min(0.6, Math.max(0.08, r.longestStreakDays / 60));
  ctx.arc(cx, cy, 31, -Math.PI / 3, -Math.PI / 3 + Math.PI * 2 * streakRatio);
  ctx.stroke();

  ctx.beginPath();
  ctx.fillStyle = p.accent;
  ctx.arc(cx, cy, 4, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawArchetypePill(ctx, x, y, text, p, fontSans) {
  ctx.save();
  ctx.font = `600 12px ${fontSans}`;
  const padX = 11;
  const pillH = 26;
  const pillW = ctx.measureText(text).width + padX * 2;
  ctx.fillStyle = p.accentSoft;
  roundRect(ctx, x, y, pillW, pillH, 13);
  ctx.fill();
  ctx.strokeStyle = p.border;
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = p.accentText;
  ctx.fillText(text, x + padX, y + 17);
  ctx.restore();
}

function drawRule(ctx, x1, y, x2, color) {
  ctx.beginPath();
  ctx.moveTo(x1, y);
  ctx.lineTo(x2, y);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.stroke();
}

function truncateCanvasText(ctx, text, maxWidth) {
  const normalized = String(text || '').trim();
  if (!normalized) return '';
  if (ctx.measureText(normalized).width <= maxWidth) return normalized;

  const ellipsis = '…';
  const glyphs = Array.from(normalized);
  let fitted = '';
  for (let i = 0; i < glyphs.length; i += 1) {
    const candidate = fitted + glyphs[i];
    if (ctx.measureText(candidate + ellipsis).width > maxWidth) {
      break;
    }
    fitted = candidate;
  }
  return fitted ? `${fitted}${ellipsis}` : ellipsis;
}

function formatPosterAttributionLine(ctx, displayName, partnerName, maxWidth) {
  const rawUser = String(displayName || '').trim() || 'CatsCo 用户';
  const rawPartner = String(partnerName || '').trim() || 'AI 员工';
  const sep = ' × ';
  const suffix = ' · 脱敏分享视图';
  const full = `${rawUser}${sep}${rawPartner}${suffix}`;
  if (ctx.measureText(full).width <= maxWidth) {
    return full;
  }

  const fixedWidth = ctx.measureText(sep + suffix).width;
  const namesBudget = Math.max(64, maxWidth - fixedWidth);
  const halfBudget = namesBudget / 2;
  const userWidth = ctx.measureText(rawUser).width;
  const partnerWidth = ctx.measureText(rawPartner).width;

  let userBudget = halfBudget;
  let partnerBudget = namesBudget - halfBudget;
  if (userWidth <= halfBudget) {
    userBudget = userWidth;
    partnerBudget = namesBudget - userWidth;
  } else if (partnerWidth <= halfBudget) {
    partnerBudget = partnerWidth;
    userBudget = namesBudget - partnerWidth;
  }

  const fitUser = truncateCanvasText(ctx, rawUser, userBudget);
  const fitPartner = truncateCanvasText(ctx, rawPartner, partnerBudget);
  return `${fitUser}${sep}${fitPartner}${suffix}`;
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
