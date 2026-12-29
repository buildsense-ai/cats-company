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

export function drawYearReviewPosterOnCanvas(canvas, review, { scale = 2 } = {}) {
  const r = review?.chapters instanceof Set ? review : normalizeYearReview(review);
  const width = 720;
  const height = 1000;
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;

  ctx.save();
  ctx.scale(scale, scale);

  const fontSerif = 'Georgia, "Songti SC", "STSong", "Noto Serif SC", SimSun, serif';
  const fontSans = '"Inter", "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif';
  const fontMono = '"JetBrains Mono", "SFMono-Regular", Menlo, monospace';

  // 1. Warm museum cotton rag stock with subtle vignette illumination
  const bgGrad = ctx.createRadialGradient(140, 110, 40, width * 0.5, height * 0.48, 760);
  bgGrad.addColorStop(0, '#FCF9F2');
  bgGrad.addColorStop(0.58, '#F6F0E4');
  bgGrad.addColorStop(1, '#EBE2D0');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  // Fine archival double frame & printers' corner registration marks
  ctx.strokeStyle = '#CFC3AC';
  ctx.lineWidth = 1;
  ctx.strokeRect(28, 28, width - 56, height - 56);
  ctx.strokeStyle = '#E1D8C7';
  ctx.strokeRect(34, 34, width - 68, height - 68);
  drawCornerMarks(ctx, 22, 22, width - 44, height - 44, 8, '#9B7438');

  // 2. Top Studio Monograph Colophon
  ctx.fillStyle = '#12614C';
  ctx.fillRect(58, 60, 26, 2.5);
  ctx.fillStyle = '#17211C';
  ctx.font = `600 15px ${fontSerif}`;
  ctx.fillText(`CATSCO STUDIO MONOGRAPH · ${r.year} 年度典藏工作年鉴`, 58, 86);

  ctx.fillStyle = '#55615B';
  ctx.font = `400 12.5px ${fontSans}`;
  const partnerName = r.topPartner?.displayName || 'AI 员工';
  ctx.fillText(`${r.displayName} × ${partnerName} · 脱敏典藏分享印张`, 58, 108);

  // Decorative miniature orbital astrolabe medallion top-right
  drawPosterAstrolabe(ctx, width - 118, 134, r);

  // 3. Archetype Serif Display Title + Carved Cinnabar Studio Seal
  ctx.fillStyle = '#17211C';
  ctx.font = `700 42px ${fontSerif}`;
  ctx.fillText(r.archetype.title, 58, 174);

  const titleW = ctx.measureText(r.archetype.title).width;
  drawCinnabarSeal(ctx, Math.min(width - 216, 58 + titleW + 18), 136, archetypeSealChars(r.archetype.id), fontSerif);

  // Ruled dedication quote block
  const quoteTop = 210;
  ctx.fillStyle = 'rgba(255, 252, 244, 0.72)';
  roundRect(ctx, 58, quoteTop, width - 116, 92, 10);
  ctx.fill();
  ctx.strokeStyle = '#DDD3C0';
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = '#B23E2A';
  ctx.font = `700 26px ${fontSerif}`;
  ctx.fillText('“', 72, quoteTop + 32);

  ctx.fillStyle = '#2B3630';
  ctx.font = `400 14.5px ${fontSerif}`;
  drawWrappedText(ctx, r.partnerNote || r.archetype.summary, 98, quoteTop + 31, width - 176, 24, 3);

  drawRule(ctx, 58, 326, width - 58, '#D7CCB8');

  // 4. Four Oversized Architectural Tabular Figures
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
      ctx.strokeStyle = '#E0D6C4';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.fillStyle = idx === 1 ? '#12614C' : '#17211C';
    ctx.font = `700 32px ${fontMono}`;
    ctx.fillText(stat.value, x, 376);
    const numW = ctx.measureText(stat.value).width;
    ctx.fillStyle = '#55615B';
    ctx.font = `500 12.5px ${fontSans}`;
    ctx.fillText(stat.unit, x + numW + 4, 375);
    ctx.fillStyle = '#4B5751';
    ctx.font = `400 12px ${fontSans}`;
    ctx.fillText(stat.label, x, 402);
  });

  drawRule(ctx, 58, 432, width - 58, '#D7CCB8');

  // 5. Twelve-Month Horizon Wave & Architectural Monolith Chart
  ctx.fillStyle = '#17211C';
  ctx.font = `600 15.5px ${fontSerif}`;
  ctx.fillText('十二月协作节律年谱', 58, 464);

  if (r.busiestMonth > 0) {
    const peakLabel = `${r.busiestMonth} 月达全年峰值${r.peakWindow ? ` · ${r.peakWindow}` : ''}`;
    ctx.fillStyle = '#55615B';
    ctx.font = `400 12px ${fontSans}`;
    ctx.fillText(peakLabel, width - 58 - ctx.measureText(peakLabel).width, 463);
  }

  const chartX = 58;
  const chartTop = 486;
  const chartW = width - 116;
  const chartH = 124;

  // Fine horizontal guide hairlines
  [0.25, 0.5, 0.75, 1].forEach((ratio) => {
    const gy = chartTop + Math.round(chartH * ratio);
    drawDashedRule(ctx, chartX, gy, chartX + chartW, '#E3DAC8');
  });

  // Smooth horizon curve behind monoliths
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
  ctx.strokeStyle = 'rgba(18, 97, 76, 0.35)';
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.lineTo(pts[pts.length - 1].x, chartTop + chartH);
  ctx.lineTo(pts[0].x, chartTop + chartH);
  ctx.closePath();
  const waveGrad = ctx.createLinearGradient(0, chartTop, 0, chartTop + chartH);
  waveGrad.addColorStop(0, 'rgba(18, 97, 76, 0.16)');
  waveGrad.addColorStop(1, 'rgba(18, 97, 76, 0.01)');
  ctx.fillStyle = waveGrad;
  ctx.fill();
  ctx.restore();

  pts.forEach((pt, index) => {
    const isPeak = pt.days > 0 && index + 1 === r.busiestMonth;
    ctx.fillStyle = pt.days > 0
      ? (isPeak ? '#12614C' : '#6FA896')
      : '#E2D9C7';
    roundRect(ctx, pt.bx, chartTop + chartH - pt.bh, barWidth, pt.bh, 3);
    ctx.fill();

    if (isPeak) {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y - 7, 3.2, 0, Math.PI * 2);
      ctx.fillStyle = '#B23E2A';
      ctx.fill();
    }

    ctx.fillStyle = isPeak ? '#17211C' : '#5A6660';
    ctx.font = `${isPeak ? '600' : '400'} 11px ${fontMono}`;
    const label = `${index + 1}月`;
    ctx.fillText(label, pt.x - ctx.measureText(label).width / 2, chartTop + chartH + 20);
  });

  drawRule(ctx, 58, 654, width - 58, '#D7CCB8');

  // 6. Catalog Raisonné Dotted-Leader Index (Execution & Archive Summary)
  ctx.fillStyle = '#17211C';
  ctx.font = `600 15.5px ${fontSerif}`;
  ctx.fillText(`馆藏协作目录 · 主力搭档「${partnerName}」`, 58, 688);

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
    ctx.fillStyle = '#2B3630';
    ctx.font = `400 13.5px ${fontSans}`;
    ctx.fillText(row.label, 58, y);
    const leftEnd = 58 + ctx.measureText(row.label).width + 12;

    ctx.fillStyle = '#17211C';
    ctx.font = `600 13.5px ${fontMono}`;
    const valW = ctx.measureText(row.value).width;
    const rightStart = width - 58 - valW;
    ctx.fillText(row.value, rightStart, y);

    if (rightStart - 12 > leftEnd) {
      drawDashedRule(ctx, leftEnd, y - 4, rightStart - 12, '#CFC4B0');
    }
  });

  // 7. Archival Colophon Footer
  drawRule(ctx, 58, height - 88, width - 58, '#D7CCB8');
  ctx.fillStyle = '#4B5751';
  ctx.font = `500 12px ${fontSerif}`;
  ctx.fillText('CatsCo · 让同一个 AI 员工跨越你授权的每台电脑完成真实工作', 58, height - 58);

  const editionCode = `EDITION ${r.year} · PRIVACY SEALED`;
  ctx.fillStyle = '#7A6646';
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

function drawCornerMarks(ctx, x, y, w, h, len, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.2;
  const corners = [
    [x, y + len, x, y, x + len, y],
    [x + w - len, y, x + w, y, x + w, y + len],
    [x, y + h - len, x, y + h, x + len, y + h],
    [x + w - len, y + h, x + w, y + h, x + w, y + h - len],
  ];
  corners.forEach(([x1, y1, cx, cy, x2, y2]) => {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(cx, cy);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  });
  ctx.restore();
}

function drawPosterAstrolabe(ctx, cx, cy, r) {
  ctx.save();
  ctx.strokeStyle = 'rgba(155, 116, 56, 0.32)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(cx, cy, 44, 0, Math.PI * 2);
  ctx.stroke();

  ctx.beginPath();
  ctx.setLineDash([2, 3]);
  ctx.arc(cx, cy, 34, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  const activeRatio = Math.min(1, Math.max(0.14, r.activeDays / Math.max(1, Math.min(365, r.companionDays))));
  ctx.beginPath();
  ctx.strokeStyle = '#12614C';
  ctx.lineWidth = 2.6;
  ctx.arc(cx, cy, 44, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * activeRatio);
  ctx.stroke();

  ctx.beginPath();
  ctx.strokeStyle = '#B23E2A';
  ctx.lineWidth = 2;
  const streakRatio = Math.min(0.6, Math.max(0.08, r.longestStreakDays / 60));
  ctx.arc(cx, cy, 34, -Math.PI / 3, -Math.PI / 3 + Math.PI * 2 * streakRatio);
  ctx.stroke();

  ctx.beginPath();
  ctx.fillStyle = '#12614C';
  ctx.arc(cx, cy, 4, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawCinnabarSeal(ctx, x, y, [topTwo, bottomTwo], fontSerif) {
  ctx.save();
  ctx.translate(x + 24, y + 24);
  ctx.rotate(-0.1);
  ctx.strokeStyle = '#B23E2A';
  ctx.lineWidth = 1.8;
  roundRect(ctx, -22, -22, 44, 44, 4);
  ctx.stroke();
  ctx.lineWidth = 0.8;
  roundRect(ctx, -18.5, -18.5, 37, 37, 2);
  ctx.stroke();
  ctx.fillStyle = 'rgba(178, 62, 42, 0.08)';
  ctx.fill();

  ctx.fillStyle = '#B23E2A';
  ctx.font = `700 13px ${fontSerif}`;
  ctx.textAlign = 'center';
  ctx.fillText(topTwo, 0, -3);
  ctx.fillText(bottomTwo, 0, 13);
  ctx.restore();
}

function drawRule(ctx, x1, y, x2, color = '#D7CCB8') {
  ctx.beginPath();
  ctx.moveTo(x1, y);
  ctx.lineTo(x2, y);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.stroke();
}

function drawDashedRule(ctx, x1, y, x2, color = '#D7CCB8') {
  ctx.save();
  ctx.beginPath();
  ctx.setLineDash([2, 4]);
  ctx.moveTo(x1, y);
  ctx.lineTo(x2, y);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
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
