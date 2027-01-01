export const DEFAULT_YEAR_REVIEW_YEAR = 2026;
export const YEAR_REVIEW_AVAILABLE = false;

export function isYearReviewAvailable({ available = YEAR_REVIEW_AVAILABLE } = {}) {
  return available === true;
}

export function hasYearReviewOpenParam(search = '') {
  return new URLSearchParams(search).getAll('open').includes('year-review');
}

export function stripYearReviewOpenParam(search = '') {
  const params = new URLSearchParams(search);
  if (!params.getAll('open').includes('year-review')) {
    const existing = params.toString();
    return existing ? `?${existing}` : '';
  }
  const next = new URLSearchParams();
  for (const [key, value] of params.entries()) {
    if (key === 'open' && value === 'year-review') continue;
    next.append(key, value);
  }
  const serialized = next.toString();
  return serialized ? `?${serialized}` : '';
}

export function resolveYearReviewEntry({
  isTide = false,
  search = '',
  requestedOpen = '',
  yearReviewLinkHandled = false,
  available = YEAR_REVIEW_AVAILABLE,
} = {}) {
  const isAvailable = isYearReviewAvailable({ available });
  const enabled = isAvailable && !isTide;
  const hasDeepLink = search
    ? hasYearReviewOpenParam(search)
    : requestedOpen === 'year-review';
  const primaryOpen = search
    ? (new URLSearchParams(search).get('open') || '')
    : requestedOpen;
  const openFromDeepLink = enabled && primaryOpen === 'year-review' && !yearReviewLinkHandled;
  return {
    enabled,
    openFromDeepLink,
    deferOnboarding: openFromDeepLink,
    shouldStripStaleDeepLink: !isAvailable && hasDeepLink,
  };
}

export function yearReviewBannerStorageKey(uid, year = DEFAULT_YEAR_REVIEW_YEAR) {
  const normalized = String(uid || '').trim();
  const normalizedYear = Number(year) || DEFAULT_YEAR_REVIEW_YEAR;
  return normalized ? `cc_year_review_${normalizedYear}_banner_dismissed:${normalized}` : '';
}

export function isLeapYear(year) {
  const y = Number(year) || DEFAULT_YEAR_REVIEW_YEAR;
  return (y % 4 === 0 && y % 100 !== 0) || (y % 400 === 0);
}

export function daysInYear(year) {
  return isLeapYear(year) ? 366 : 365;
}

export function monthDaysInYear(year, monthIdx) {
  return new Date(Date.UTC(Number(year) || DEFAULT_YEAR_REVIEW_YEAR, monthIdx + 1, 0)).getUTCDate();
}

export function monthOffsetInYear(year, monthIdx) {
  const y = Number(year) || DEFAULT_YEAR_REVIEW_YEAR;
  return Math.round((Date.UTC(y, monthIdx, 1) - Date.UTC(y, 0, 1)) / 86400000);
}

export function dayIndexToDateLabel(year, dayIdx) {
  const y = Number(year) || DEFAULT_YEAR_REVIEW_YEAR;
  const dt = new Date(Date.UTC(y, 0, 1 + Math.max(0, Number(dayIdx) || 0)));
  return `${dt.getUTCMonth() + 1} 月 ${dt.getUTCDate()} 日`;
}

export function formatChineseDate(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (isoMatch) {
    return `${Number(isoMatch[2])} 月 ${Number(isoMatch[3])} 日`;
  }
  const mmddMatch = /^(\d{1,2})[/-](\d{1,2})$/.exec(s);
  if (mmddMatch) {
    return `${Number(mmddMatch[1])} 月 ${Number(mmddMatch[2])} 日`;
  }
  return s;
}

function normalizeSeriesList(rawList) {
  if (!Array.isArray(rawList)) return [];
  return rawList
    .filter((item) => item && typeof item === 'object')
    .map((item) => {
      const hasMonthly = Array.isArray(item.monthly) && item.monthly.length === 12;
      const monthly = hasMonthly
        ? item.monthly.map((v) => Math.max(0, Number(v) || 0))
        : [];
      const months = Number(item.months) || monthly.filter((v) => v > 0).length;
      const count = Math.max(0, Number(item.count) || monthly.reduce((a, b) => a + b, 0));
      return {
        key: String(item.key || item.label || '').trim(),
        label: String(item.label || '').trim() || '未命名项',
        role: String(item.role || '').trim(),
        avatarUrl: String(item.avatar_url || '').trim(),
        isOwned: Boolean(item.is_owned),
        count,
        months,
        monthly,
      };
    })
    .filter((item) => item.count > 0);
}

export function normalizeYearReview(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const year = Number(source.year) || DEFAULT_YEAR_REVIEW_YEAR;
  const totalYearDays = daysInYear(year);
  const monthlyActive = Array.isArray(source.monthly_active_days) && source.monthly_active_days.length === 12
    ? source.monthly_active_days.map((v) => Math.max(0, Number(v) || 0))
    : Array(12).fill(0);
  const monthlyTurns = Array.isArray(source.monthly_turns) && source.monthly_turns.length === 12
    ? source.monthly_turns.map((v) => Math.max(0, Number(v) || 0))
    : Array(12).fill(0);

  const activeDays = Math.max(0, Number(source.active_days) || 0);
  const longestStreakDays = Math.max(0, Number(source.longest_streak_days) || 0);
  const busiestMonth = Math.max(0, Math.min(12, Number(source.busiest_month) || 0));

  const rawDailyProvided = Array.isArray(source.daily_turns)
    && (source.daily_turns.length === 365 || source.daily_turns.length === 366);
  const parsedDaily = rawDailyProvided
    ? Array.from({ length: totalYearDays }, (_, i) => Math.max(0, Number(source.daily_turns[i]) || 0))
    : [];
  const hasNonZeroDaily = parsedDaily.some((v) => v > 0);
  const hasDailyTurns = rawDailyProvided && (activeDays === 0 || hasNonZeroDaily);
  const dailyTurns = hasDailyTurns ? parsedDaily : [];

  let firstActiveIdx = -1;
  let lastActiveIdx = -1;
  if (hasDailyTurns) {
    for (let d = 0; d < dailyTurns.length; d += 1) {
      if (dailyTurns[d] > 0) {
        if (firstActiveIdx < 0) firstActiveIdx = d;
        lastActiveIdx = d;
      }
    }
  }

  let derivedStreakStart = '';
  let derivedStreakEnd = '';
  if (hasDailyTurns && !source.streak_start_date && longestStreakDays > 1) {
    let bestLen = 0;
    let bestEnd = -1;
    let curLen = 0;
    for (let d = 0; d < dailyTurns.length; d += 1) {
      if (dailyTurns[d] > 0) {
        curLen += 1;
        if (curLen > bestLen) {
          bestLen = curLen;
          bestEnd = d;
        }
      } else {
        curLen = 0;
      }
    }
    if (bestLen > 1 && bestEnd >= 0) {
      derivedStreakStart = dayIndexToDateLabel(year, bestEnd - bestLen + 1);
      derivedStreakEnd = dayIndexToDateLabel(year, bestEnd);
    }
  }

  const execution = source.execution && typeof source.execution === 'object' ? source.execution : {};
  const deliverables = source.deliverables && typeof source.deliverables === 'object' ? source.deliverables : {};
  const memory = source.memory && typeof source.memory === 'object' ? source.memory : {};
  const evolution = source.evolution && typeof source.evolution === 'object' ? source.evolution : {};
  const archetype = source.archetype && typeof source.archetype === 'object' ? source.archetype : {};

  const normalizedExecution = {
    totalToolCalls: Math.max(0, Number(execution.total_tool_calls) || 0),
    fileActions: Math.max(0, Number(execution.file_actions) || 0),
    commandActions: Math.max(0, Number(execution.command_actions) || 0),
    delegationActions: Math.max(0, Number(execution.delegation_actions) || 0),
    memoryActions: Math.max(0, Number(execution.memory_actions) || 0),
    surfaceActions: Math.max(0, Number(execution.surface_actions) || 0),
    otherActions: Math.max(0, Number(execution.other_actions) || 0),
    remoteTargetCalls: Math.max(0, Number(execution.remote_target_calls) || 0),
    authorizedDevices: Math.max(0, Number(execution.authorized_devices) || 0),
  };

  let toolSeries = normalizeSeriesList(source.tool_series);
  if (toolSeries.length === 0 && normalizedExecution.totalToolCalls > 0) {
    toolSeries = buildExecutionBreakdown(normalizedExecution).map((item) => ({
      key: item.id,
      label: item.label,
      role: '',
      avatarUrl: '',
      isOwned: false,
      count: item.count,
      months: 0,
      monthly: [],
    }));
  }

  const rawRevisit = source.revisit && typeof source.revisit === 'object' ? source.revisit : null;
  const revisit = rawRevisit && Number(rawRevisit.gap_days) >= 14
    ? {
        label: String(rawRevisit.label || '').trim() || '长线工作主题',
        gapDays: Math.max(14, Number(rawRevisit.gap_days) || 14),
        startDay: Math.max(0, Number(rawRevisit.start_day) || 0),
        endDay: Math.max(0, Number(rawRevisit.end_day) || 0),
        startDate: String(rawRevisit.start_date || '').trim(),
        endDate: String(rawRevisit.end_date || '').trim(),
        beforeTitle: String(rawRevisit.before_title || '').trim(),
        afterTitle: String(rawRevisit.after_title || '').trim(),
        activeDays: Array.isArray(rawRevisit.active_days)
          ? rawRevisit.active_days.map((d) => Math.max(0, Number(d) || 0))
          : [],
      }
    : null;

  const journey = Array.isArray(source.journey)
    ? source.journey
      .filter((s) => s && typeof s === 'object' && String(s.title || '').trim())
      .map((s) => ({
        date: String(s.date || '').trim(),
        day: Math.max(0, Number(s.day) || 0),
        title: String(s.title || '').trim(),
        project: String(s.project || '').trim(),
      }))
    : [];

  return {
    year,
    mode: source.mode === 'full' ? 'full' : 'starter',
    generatedAt: String(source.generated_at || ''),
    displayName: String(source.display_name || '').trim() || 'CatsCo 用户',
    avatarUrl: String(source.avatar_url || ''),
    joinedAt: String(source.joined_at || ''),
    companionDays: Math.max(1, Number(source.companion_days) || 1),
    activeDays,
    longestStreakDays,
    lateNightDays: Math.max(0, Number(source.late_night_days) || 0),
    userMessages: Math.max(0, Number(source.user_messages) || 0),
    partnerReplies: Math.max(0, Number(source.partner_replies) || 0),
    privateTasksCount: Math.max(0, Number(source.private_tasks_count) || 0),
    collaborativeGroups: Math.max(0, Number(source.collaborative_groups) || 0),
    peakWindow: String(source.peak_window || '').trim(),
    busiestMonth,
    monthlyActiveDays: monthlyActive,
    monthlyTurns,
    hasDailyTurns,
    dailyTurns,
    firstActiveDate: source.first_active_date
      ? formatChineseDate(source.first_active_date)
      : (firstActiveIdx >= 0 ? dayIndexToDateLabel(year, firstActiveIdx) : ''),
    lastActiveDate: source.last_active_date
      ? formatChineseDate(source.last_active_date)
      : (lastActiveIdx >= 0 ? dayIndexToDateLabel(year, lastActiveIdx) : ''),
    streakStartDate: source.streak_start_date
      ? formatChineseDate(source.streak_start_date)
      : derivedStreakStart,
    streakEndDate: source.streak_end_date
      ? formatChineseDate(source.streak_end_date)
      : derivedStreakEnd,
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
    partnerSeries: normalizeSeriesList(source.partner_series),
    toolSeries,
    projectSeries: normalizeSeriesList(source.project_series),
    revisit,
    journey,
    crossMonthLinks: Math.max(0, Number(source.cross_month_links) || 0),
    archetype: {
      id: String(archetype.id || 'new_partner'),
      title: String(archetype.title || '').trim() || '工作搭档',
      summary: String(archetype.summary || '').trim(),
    },
    partnerNote: String(source.partner_note || '').trim(),
    chapters: new Set(Array.isArray(source.chapters) ? source.chapters : []),
    execution: normalizedExecution,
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
  const acts = [
    { id: 'cover', label: '序章' },
    { id: 'days', label: '落笔的日子' },
  ];
  if (review.hasDailyTurns && review.activeDays >= 2) {
    acts.push({ id: 'ring', label: '日常印记' });
  }
  if (review.chapters.has('rhythm')) {
    acts.push({ id: 'rhythm', label: '逐月回望' });
  }
  if (review.chapters.has('execution')) {
    acts.push({ id: 'execution', label: '搭档与能力' });
  }
  if (
    review.chapters.has('deliverables')
    || review.chapters.has('memory')
    || review.chapters.has('evolution')
    || (review.projectSeries && review.projectSeries.length > 0)
  ) {
    acts.push({ id: 'archive', label: '馆藏与项目' });
  }
  if (review.revisit && review.revisit.gapDays >= 14) {
    acts.push({ id: 'revisit', label: '再次拾起' });
  }
  if (review.journey && review.journey.length >= 2) {
    acts.push({ id: 'chain', label: '跨月脉络' });
  }
  acts.push({ id: 'poster', label: '年度海报' });
  acts.push({ id: 'atlas', label: '年度全景' });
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

// Copperplate geometry generators shared by interactive letter sheets and 2x prints.
export function buildGuillocheStrands(strandCount = 72, steps = 320, baseR = 216) {
  const tau = Math.PI * 2;
  const strands = [];
  for (let j = 0; j < strandCount; j += 1) {
    const phase = j / Math.max(1, strandCount - 1);
    const pts = [];
    for (let i = 0; i <= steps; i += 1) {
      const a = (tau * i) / steps;
      const k = a + phase * 0.91;
      const r = baseR
        + 13 * Math.cos(3 * a + phase * 4.8)
        + 7.5 * Math.sin(8 * a - phase * 3.2)
        + 26 * Math.sin(5 * a + phase * tau + 0.55 * Math.cos(k * 4))
        + 10 * Math.sin(2 * a - phase * tau);
      const x = (Math.sin(a) * r).toFixed(1);
      const y = (-Math.cos(a) * r).toFixed(1);
      pts.push(`${x},${y}`);
    }
    strands.push({
      key: j,
      d: `M${pts.join('L')}Z`,
      major: j % 11 === 0,
      opacity: Number((0.32 + (0.42 * (1 + Math.sin(j * 0.16))) / 2).toFixed(3)),
    });
  }
  return strands;
}

export function buildMonthContourSeal(dayValues, globalMax = 1) {
  const len = Math.max(1, dayValues.length);
  const tau = Math.PI * 2;
  const safeMax = Math.max(1, globalMax);
  const readings = dayValues.map((n) => Math.cbrt(Math.max(0, n) / safeMax));
  const hasAny = dayValues.some((v) => v > 0);
  const rings = [];

  if (hasAny) {
    const knots = 64;
    const localMax = Math.max(...dayValues);
    const peakAngle = (tau * Math.max(0, dayValues.indexOf(localMax))) / len;
    const guide = Array.from({ length: knots }, (_, i) => {
      const u = (i * tau) / knots;
      let weight = 0;
      let level = 0;
      readings.forEach((n, j) => {
        const arc = (2 * Math.sin((u - (j * tau) / len) / 2) * len) / tau;
        const w = Math.exp(-0.5 * ((arc / 1.24) ** 2));
        weight += w;
        level += n * w;
      });
      return [u, level / Math.max(0.0001, weight)];
    });

    for (let k = 0; k < 15; k += 1) {
      const phase = (tau * k) / 15;
      const pts = guide.map(([u, v]) => {
        const a = u + 0.13 * Math.sin(phase + u - peakAngle);
        const fold = 0.56 * Math.cos(phase + 3 * (u - peakAngle))
          + 0.44 * Math.cos(phase - 2 * (u - peakAngle));
        const rad = 33 + v * 9.5 + (9.5 + v * 2.8) * fold;
        return [Number((rad * Math.sin(a)).toFixed(2)), Number((-rad * Math.cos(a)).toFixed(2))];
      });
      const at = (i) => pts[(i + knots) % knots];
      const ctrl = (i, sign) => at(i).map((val, idx) => (
        Number((val + (sign * (at(i + 1)[idx] - at(i - 1)[idx])) / 6).toFixed(2))
      ));
      let d = `M${pts[0][0]},${pts[0][1]}`;
      for (let i = 0; i < knots; i += 1) {
        const c1 = ctrl(i, 1);
        const c2 = ctrl(i + 1, -1);
        const end = at(i + 1);
        d += `C${c1[0]},${c1[1]} ${c2[0]},${c2[1]} ${end[0]},${end[1]}`;
      }
      rings.push(`${d}Z`);
    }
  }

  const localMax = Math.max(0, ...dayValues);
  const ticks = dayValues.map((v, i) => {
    const u = (tau * i) / len;
    const h = 55 + 12 * readings[i];
    const x1 = Number((53 * Math.sin(u)).toFixed(2));
    const y1 = Number((-53 * Math.cos(u)).toFixed(2));
    const x2 = Number((h * Math.sin(u)).toFixed(2));
    const y2 = Number((-h * Math.cos(u)).toFixed(2));
    return {
      day: i + 1,
      value: v,
      x1,
      y1,
      x2,
      y2,
      isPeak: v > 0 && v === localMax,
    };
  });

  return { rings, ticks };
}

export function buildMonthAggregateSeal(monthTurns, maxMonthTurns) {
  const safeMax = Math.max(1, maxMonthTurns || 1);
  const ratio = monthTurns > 0 ? Math.sqrt(Math.min(1, monthTurns / safeMax)) : 0;
  const rings = [];
  if (ratio > 0) {
    const tau = Math.PI * 2;
    const knots = 24;
    for (let k = 0; k < 12; k += 1) {
      const phase = (tau * k) / 12;
      const pts = Array.from({ length: knots }, (_, idx) => {
        const u = (tau * idx) / knots;
        const fold = 0.55 * Math.cos(phase + 3 * u) + 0.45 * Math.cos(phase - 2 * u);
        const rad = 31 + ratio * 10 + (7 + ratio * 3.2) * fold;
        return [Number((rad * Math.sin(u)).toFixed(2)), Number((-rad * Math.cos(u)).toFixed(2))];
      });
      const at = (i) => pts[(i + knots) % knots];
      const ctrl = (i, sign) => at(i).map((val, idx) => (
        Number((val + (sign * (at(i + 1)[idx] - at(i - 1)[idx])) / 6).toFixed(2))
      ));
      let d = `M${pts[0][0]},${pts[0][1]}`;
      for (let i = 0; i < knots; i += 1) {
        const c1 = ctrl(i, 1);
        const c2 = ctrl(i + 1, -1);
        const end = at(i + 1);
        d += `C${c1[0]},${c1[1]} ${c2[0]},${c2[1]} ${end[0]},${end[1]}`;
      }
      rings.push(`${d}Z`);
    }
  }
  return { rings, ticks: [] };
}

export function buildYearReviewAtlasModel(review, actsInput) {
  const r = review?.chapters instanceof Set ? review : normalizeYearReview(review);
  const acts = Array.isArray(actsInput) ? actsInput : buildYearReviewActs(r);
  const actIdSet = new Set(acts.map((a) => a.id));
  const monthSeries = r.monthlyTurns.some((v) => v > 0) ? r.monthlyTurns : r.monthlyActiveDays;
  const activeMonthCount = r.monthlyActiveDays.filter((v) => v > 0).length;
  const deliverableTotal = r.deliverables.filesCount
    + r.deliverables.officeRevisions
    + r.deliverables.annotatedReviews;

  let rhythmTitle = '全年协作节律';
  let rhythmCaption = `活跃 ${activeMonthCount} 个月`;
  if (r.busiestMonth >= 1 && r.busiestMonth <= 12) {
    const bmIdx = r.busiestMonth - 1;
    const bmTurns = r.monthlyTurns[bmIdx] || 0;
    const bmDays = r.monthlyActiveDays[bmIdx] || 0;
    rhythmTitle = `${r.busiestMonth} 月达峰值`;
    rhythmCaption = bmTurns > 0
      ? `当月 ${bmTurns} 回合（活跃 ${bmDays} 天）· 全年活跃 ${activeMonthCount} 个月`
      : `当月活跃 ${bmDays} 天 · 全年活跃 ${activeMonthCount} 个月`;
  }

  const tiles = [
    {
      id: 'ring',
      target: actIdSet.has('ring') ? 'ring' : 'days',
      kind: r.hasDailyTurns ? 'heatmap' : 'monthly-strip',
      title: `${r.activeDays} 天并肩`,
      caption: `最长连续 ${r.longestStreakDays} 天 · 相识 ${r.companionDays} 天`,
    },
    {
      id: 'rhythm',
      target: actIdSet.has('rhythm') ? 'rhythm' : 'days',
      kind: 'ridge',
      title: rhythmTitle,
      caption: rhythmCaption,
    },
  ];

  if (r.execution.totalToolCalls > 0 || r.execution.authorizedDevices > 0 || r.execution.remoteTargetCalls > 0) {
    tiles.push({
      id: 'execution',
      target: actIdSet.has('execution') ? 'execution' : 'days',
      kind: 'sankey',
      title: `${r.execution.totalToolCalls} 次工具执行`,
      caption: r.execution.authorizedDevices > 0
        ? `当前授权 ${r.execution.authorizedDevices} 台 · 跨端调度 ${r.execution.remoteTargetCalls} 次`
        : (r.execution.remoteTargetCalls > 0 ? `历史跨端调度 ${r.execution.remoteTargetCalls} 次` : '多端工作席位实时响应'),
    });
  }

  if (deliverableTotal > 0 || r.deliverables.imagesCount > 0 || r.deliverables.voiceCount > 0) {
    tiles.push({
      id: 'archive',
      target: actIdSet.has('archive') ? 'archive' : 'poster',
      kind: 'deliverables',
      title: `${deliverableTotal} 项交付与修订`,
      caption: r.deliverables.officeRevisions > 0
        ? `含最后在线修订 Office 附件 ${r.deliverables.officeRevisions} 份`
        : `文件交付 ${r.deliverables.filesCount} 份 · 视觉 ${r.deliverables.imagesCount} 张`,
    });
  }

  if (r.memory.wikiCount > 0 || r.evolution.skillEvolutions > 0 || r.deliverables.projectsCount > 0) {
    tiles.push({
      id: 'memory',
      target: actIdSet.has('archive') ? 'archive' : 'poster',
      kind: 'memory',
      title: `${r.memory.wikiCount} 篇长期记忆`,
      caption: `推进 ${r.deliverables.projectsCount} 个项目 · 技能进化 ${r.evolution.skillEvolutions} 次`,
    });
  }

  if (r.revisit) {
    tiles.push({
      id: 'revisit',
      target: actIdSet.has('revisit') ? 'revisit' : (actIdSet.has('archive') ? 'archive' : 'days'),
      kind: 'revisit',
      title: `时隔 ${r.revisit.gapDays} 天重拾`,
      caption: '长线主题跨月接续推进',
    });
  } else if (r.journey.length >= 2) {
    const span = Math.max(1, r.journey[r.journey.length - 1].day - r.journey[0].day);
    tiles.push({
      id: 'chain',
      target: actIdSet.has('chain') ? 'chain' : (actIdSet.has('archive') ? 'archive' : 'days'),
      kind: 'chain',
      title: `跨越 ${span} 天`,
      caption: `${r.journey.length} 个阶段节点彼此呼应`,
    });
  } else if (r.crossMonthLinks > 0) {
    tiles.push({
      id: 'chain',
      target: actIdSet.has('chain') ? 'chain' : (actIdSet.has('archive') ? 'archive' : 'days'),
      kind: 'chain',
      title: `${r.crossMonthLinks} 条跨月脉络`,
      caption: '多月持续演进的工作主线',
    });
  }

  return {
    monthSeries,
    deliverableTotal,
    tiles,
  };
}

export function buildSankeyRibbons(
  rows,
  width = 520,
  originY = 360,
  topY = 90,
  totalH = 540,
  fullDepth = 200,
  { slotAligned = false } = {},
) {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const sum = Math.max(1, rows.reduce((acc, r) => acc + (Number(r.count) || 0), 0));
  const depth = fullDepth * Math.min(1, 0.42 + 0.19 * (rows.length - 1));
  const slotH = totalH / rows.length;
  const gap = (totalH - depth) / rows.length;
  let used = 0;
  let usedLeft = 0;

  return rows.map((row, idx) => {
    const count = Math.max(0, Number(row.count) || 0);
    if (slotAligned) {
      const hLeft = Math.max(3.2, (fullDepth * count) / sum);
      const hRight = Math.max(5, Math.min(Math.max(6, slotH - 10), (depth * count) / sum));
      const centerY = topY + (idx + 0.5) * slotH;
      const a = originY - fullDepth / 2 + usedLeft;
      const b = centerY - hRight / 2;
      usedLeft += hLeft;

      const c1 = (width * 0.64).toFixed(1);
      const c2 = (width * 0.56).toFixed(1);
      const curvePair = (f) => {
        const y0 = a + hLeft * f;
        const y1 = b + hRight * f;
        return `M0 ${y0.toFixed(2)} C${c1} ${y0.toFixed(2)} ${c2} ${y1.toFixed(2)} ${width} ${y1.toFixed(2)}`;
      };
      const areaD = `${curvePair(0)} L${width} ${(b + hRight).toFixed(2)} C${c2} ${(b + hRight).toFixed(2)} ${c1} ${(a + hLeft).toFixed(2)} 0 ${(a + hLeft).toFixed(2)} Z`;

      const filamentCount = Math.max(4, Math.min(16, Math.round(hRight / 9.6) * 2));
      const filaments = [];
      for (let j = 0; j <= filamentCount; j += 1) {
        const u = j / filamentCount;
        const warped = Math.max(0, Math.min(1, u - 0.068 * Math.sin(Math.PI * 2 * u)));
        filaments.push({
          d: curvePair(warped),
          edge: j === 0 || j === filamentCount,
        });
      }

      return {
        index: idx,
        centerY: Number(centerY.toFixed(2)),
        bandHeight: Number(hRight.toFixed(2)),
        areaD,
        filaments,
      };
    }

    const h = Math.max(4, (depth * count) / sum);
    const k = fullDepth / Math.max(1, depth);
    const centerY = topY + gap * (idx + 0.5) + used + h / 2;
    const a = originY - fullDepth / 2 + used * k;
    const b = centerY - h / 2;
    used += h;

    const c1 = (width * 0.66).toFixed(1);
    const c2 = (width * 0.62).toFixed(1);
    const curve = (q) => (
      `M0 ${(a + q * k).toFixed(2)} C${c1} ${(a + q * k).toFixed(2)} ${c2} ${(b + q).toFixed(2)} ${width} ${(b + q).toFixed(2)}`
    );
    const areaD = `${curve(0)} v${h.toFixed(2)} C${c2} ${(b + h).toFixed(2)} ${c1} ${(a + h * k).toFixed(2)} 0 ${(a + h * k).toFixed(2)} Z`;

    const filamentCount = Math.max(2, Math.min(14, Math.round(h / 6.5)));
    const filaments = [];
    for (let j = 0; j <= filamentCount; j += 1) {
      const f = j / filamentCount;
      const offset = h * (f - 0.075 * Math.sin(Math.PI * 2 * f));
      filaments.push({
        d: curve(offset),
        edge: j === 0 || j === filamentCount,
      });
    }

    return {
      index: idx,
      centerY: Number(centerY.toFixed(2)),
      bandHeight: Number(h.toFixed(2)),
      areaD,
      filaments,
    };
  });
}

export function buildRidgeStrands(counts, maxHeight = 68, stepX = 34, strands = 5) {
  const safeCounts = Array.isArray(counts) && counts.length === 12 ? counts : Array(12).fill(0);
  const peak = Math.max(1, ...safeCounts);
  const heights = safeCounts.map((v) => maxHeight * Math.sqrt(Math.max(0, v) / peak));
  const paths = [];

  for (let k = 0; k <= strands; k += 1) {
    const f = k / strands;
    const pt = (j, h) => `${(j * stepX).toFixed(1)},${(-h).toFixed(1)}`;
    let d = `M${pt(-0.45, 0)}`;
    for (let j = 0; j <= 12; j += 1) {
      const a = j ? heights[j - 1] : 0;
      const b = heights[j] || 0;
      const from = j === 0 ? -0.45 : j - 1;
      const to = j === 12 ? 11.45 : j;
      const factor = 1 - f * 0.92;
      const mid = from + (to - from) * (0.28 + 0.44 * f);
      d += ` C${pt(mid, a * factor)} ${pt(mid, b * factor)} ${pt(to, b * factor)}`;
    }
    paths.push({
      key: k,
      d,
      lead: k === 0,
    });
  }

  const dots = safeCounts.map((v, j) => ({
    month: j + 1,
    value: v,
    x: Number((j * stepX).toFixed(1)),
    y: Number((-heights[j]).toFixed(1)),
    isPeak: v > 0 && v === Math.max(...safeCounts),
  }));

  return { paths, dots, heights };
}

export function buildActivityHeatmapMatrix(year, dailyTurns) {
  const totalDays = daysInYear(year);
  const values = Array.isArray(dailyTurns) ? dailyTurns : [];
  const nonZero = values.filter((n) => n > 0).sort((a, b) => a - b);
  const mid = Math.floor(nonZero.length / 2);
  const typical = nonZero.length === 0
    ? 1
    : (nonZero.length % 2 === 1 ? nonZero[mid] : (nonZero[mid - 1] + nonZero[mid]) / 2 || 1);

  const shadeFor = (n) => {
    if (!n || n <= 0) return 0;
    if (n < typical / 3) return 1;
    if (n < typical * 0.7) return 2;
    if (n < typical * 1.4) return 3;
    if (n < typical * 3) return 4;
    return 5;
  };

  const weekdayOffset = (new Date(Date.UTC(Number(year) || DEFAULT_YEAR_REVIEW_YEAR, 0, 1)).getUTCDay() + 6) % 7;
  const totalCols = Math.ceil((weekdayOffset + totalDays) / 7);
  const weeks = Array(totalCols).fill(0);
  const dailyCells = [];

  for (let d = 0; d < totalDays; d += 1) {
    const n = Math.max(0, Number(values[d]) || 0);
    const col = Math.floor((weekdayOffset + d) / 7);
    const row = (weekdayOffset + d) % 7;
    if (n > 0) weeks[col] += 1;
    dailyCells.push({
      day: d,
      col,
      row,
      count: n,
      level: shadeFor(n),
    });
  }

  const weeklyCells = [];
  weeks.forEach((activeInWeek, col) => {
    for (let row = 0; row < 7; row += 1) {
      const filled = row >= 7 - activeInWeek;
      weeklyCells.push({
        key: `${col}-${row}`,
        col,
        row,
        level: filled ? Math.max(1, Math.ceil((activeInWeek * 5) / 7)) : 0,
      });
    }
  });

  return { totalCols, dailyCells, weeklyCells, weeks };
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
      `CatsCo ${r.year} 年度来信`,
      `${r.displayName} · ${r.archetype.title}`,
      `已与 ${partnerName} 相识 ${r.companionDays} 天，新一年准备开启跨设备协同交付。`,
    ].join('\n');
  }

  const lines = [
    `CatsCo ${r.year} 年度来信`,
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
      useSerifDisplay: true,
      surface: '#232325',
      atlasSurface: '#232325',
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
      peakDot: '#7BE0C1',
      barMuted: '#323236',
      barActive: '#218C70',
      waveColors: ['#29bc95', '#52B8A6', '#5BA4C7', '#7BE0C1', '#69B5C2', '#8BB5AE'],
      ribbonColors: ['#29bc95', '#58C7B7', '#5BA4C7', '#8BA89E'],
      heatColors: ['#2F3035', '#1E463C', '#1E6352', '#21876D', '#29BC95', '#8CEAD0'],
      creaseShadow: 'rgba(0, 0, 0, 0.36)',
      creaseHighlight: 'rgba(255, 255, 255, 0.055)',
    };
  }

  if (theme === 'liquid' && liquidVariant === 'green') {
    return {
      themeId: 'liquid-green',
      isDark: true,
      useSerifDisplay: true,
      surface: '#1A1C1D',
      atlasSurface: '#1B201F',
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
      peakDot: '#8AEBD0',
      barMuted: '#27302E',
      barActive: '#208A6E',
      waveColors: ['#29bc95', '#5ECFB1', '#4BA8A4', '#7BE0C1', '#84BFA6', '#D9B668'],
      ribbonColors: ['#29bc95', '#68D7B8', '#4BA8A4', '#D9B668'],
      heatColors: ['#262F2D', '#1A453B', '#1B6453', '#1F8C71', '#29BC95', '#97F0D6'],
      creaseShadow: 'rgba(0, 8, 6, 0.44)',
      creaseHighlight: 'rgba(198, 240, 228, 0.065)',
    };
  }

  if (theme === 'liquid') {
    return {
      themeId: 'liquid',
      isDark: false,
      useSerifDisplay: true,
      surface: '#F7F9FE',
      atlasSurface: '#F7F9FE',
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
      peakDot: '#7548cf',
      barMuted: '#E2E7FA',
      barActive: '#8D96EA',
      waveColors: ['#5662d9', '#4A74CE', '#6852D6', '#7548cf', '#3F86B8', '#8F63D8'],
      ribbonColors: ['#4652C5', '#6852D6', '#3875B8', '#7548cf'],
      heatColors: ['#E6EAF6', '#CBD3F8', '#A8B5F3', '#7E8FE9', '#5662D9', '#363F9E'],
      creaseShadow: 'rgba(42, 52, 112, 0.08)',
      creaseHighlight: 'rgba(255, 255, 255, 0.85)',
    };
  }

  if (theme === 'tide') {
    if (tideMode === 'night') {
      return {
        themeId: 'tide-night',
        isDark: true,
        useSerifDisplay: true,
        surface: '#15273B',
        atlasSurface: '#172B40',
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
        peakDot: '#E8C37D',
        barMuted: '#253D52',
        barActive: '#5B8FA3',
        waveColors: ['#abd9e5', '#76AFC2', '#68B4A8', '#90C4D8', '#C6BA83', '#E8C37D'],
        ribbonColors: ['#ABD9E5', '#75B8C8', '#73B5A4', '#E0BC75'],
        heatColors: ['#223A52', '#1F4E63', '#25687E', '#35889E', '#63B6CC', '#BCE8F2'],
        creaseShadow: 'rgba(3, 10, 18, 0.45)',
        creaseHighlight: 'rgba(171, 217, 229, 0.07)',
      };
    }
    const isCoolWeather = tideMode === 'rain' || tideMode === 'shower' || tideMode === 'snow';
    const tideAccent = tideMode === 'sun'
      ? '#885b19'
      : (tideMode === 'dusk' ? '#914f37' : (isCoolWeather ? '#365f76' : '#795732'));
    const tidePeak = isCoolWeather ? '#8C583A' : tideAccent;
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
      atlasSurface: '#FFFDF8',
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
      peakDot: tidePeak,
      barMuted: '#E6E0D3',
      barActive: isCoolWeather ? '#7B9EB2' : '#B59878',
      waveColors: [tideAccent, '#365f76', '#538D84', '#859668', '#B5945B', tidePeak],
      ribbonColors: ['#2E566E', '#3D7375', '#647447', tidePeak],
      heatColors: ['#E5E1D6', '#C9D8BE', '#9EC29E', '#67A587', '#387C73', '#204B4B'],
      creaseShadow: 'rgba(86, 73, 54, 0.11)',
      creaseHighlight: 'rgba(255, 255, 248, 0.72)',
    };
  }

  return {
    themeId: 'light',
    isDark: false,
    useSerifDisplay: true,
    surface: '#FFFFFF',
    atlasSurface: '#FFFFFF',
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
    secondaryAccent: '#2B6478',
    peakDot: '#147C65',
    barMuted: '#ECECEF',
    barActive: '#7FD8BF',
    waveColors: ['#29bc95', '#1E8E79', '#246B82', '#3A6685', '#4E7D73', '#147C65'],
    ribbonColors: ['#147C65', '#1E8E79', '#257386', '#3A6685'],
    heatColors: ['#EBEEF0', '#C7EFE3', '#96E2CC', '#4FD0AD', '#22AD88', '#116B56'],
    creaseShadow: 'rgba(24, 38, 34, 0.065)',
    creaseHighlight: 'rgba(255, 255, 255, 0.86)',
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

  const fontSerif = '"Iowan Old Style", Baskerville, Georgia, "Times New Roman", "Songti SC", "STSong", "Noto Serif SC", SimSun, serif';
  const fontSans = '"Inter Variable", "Noto Sans SC Variable", "Inter", "PingFang SC", "Noto Sans SC", sans-serif';
  const fontMono = '"JetBrains Mono Variable", "JetBrains Mono", "SFMono-Regular", Menlo, monospace';
  const fontDisplay = p.useSerifDisplay ? fontSerif : fontSans;

  // 1. Theme-aligned stock surface & ambient illumination
  ctx.fillStyle = p.surface;
  ctx.fillRect(0, 0, width, height);

  const glowGrad = ctx.createRadialGradient(width - 130, 110, 20, width - 130, 110, 440);
  glowGrad.addColorStop(0, p.surfaceGlow);
  glowGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = glowGrad;
  ctx.fillRect(0, 0, width, height);

  ctx.strokeStyle = p.border;
  ctx.lineWidth = 1;
  roundRect(ctx, 26, 26, width - 52, height - 52, 14);
  ctx.stroke();

  // 2. Top CatsCo Annual Letter Masthead
  ctx.fillStyle = p.accent;
  roundRect(ctx, 58, 60, 24, 3, 1.5);
  ctx.fill();

  ctx.fillStyle = p.ink;
  ctx.font = `600 15px ${fontDisplay}`;
  ctx.fillText(`CatsCo · ${r.year} 年度来信`, 58, 86);

  const astrolabeCenterX = width - 114;
  const astrolabeOuterR = 42;
  const maxBylineRight = astrolabeCenterX - astrolabeOuterR - 18;
  const maxBylineWidth = maxBylineRight - 58;

  ctx.fillStyle = p.inkMuted;
  ctx.font = `400 12.5px ${fontSans}`;
  const partnerName = r.topPartner?.displayName || 'AI 员工';
  const bylineText = formatPosterAttributionLine(ctx, r.displayName, partnerName, maxBylineWidth);
  ctx.fillText(bylineText, 58, 108);

  drawPosterAstrolabe(ctx, astrolabeCenterX, 132, r, p);

  // 3. Archetype Title + Seal Pill
  ctx.fillStyle = p.ink;
  ctx.font = `700 40px ${fontDisplay}`;
  ctx.fillText(r.archetype.title, 58, 172);

  const titleW = ctx.measureText(r.archetype.title).width;
  const motto = archetypeSealChars(r.archetype.id).join(' · ');
  drawArchetypePill(ctx, Math.min(width - 224, 58 + titleW + 16), 143, motto, p, fontSans);

  const quoteTop = 204;
  ctx.fillStyle = p.surfaceInset;
  roundRect(ctx, 58, quoteTop, width - 116, 86, 10);
  ctx.fill();
  ctx.strokeStyle = p.borderSubtle;
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = p.inkSecondary;
  ctx.font = `400 14px ${fontDisplay}`;
  drawWrappedText(ctx, r.partnerNote || r.archetype.summary, 78, quoteTop + 30, width - 156, 22, 3);

  drawRule(ctx, 58, 314, width - 58, p.borderSubtle);

  // 4. Four Aggregate Figures (never exposing private titles)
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
      drawRule(ctx, x - 12, 332, x - 12, p.borderSubtle);
    }
    ctx.fillStyle = idx === 1 ? p.accentText : p.ink;
    ctx.font = `400 32px ${fontDisplay}`;
    ctx.fillText(stat.value, x, 366);
    const numW = ctx.measureText(stat.value).width;
    ctx.fillStyle = p.inkMuted;
    ctx.font = `500 12.5px ${fontSans}`;
    ctx.fillText(stat.unit, x + numW + 4, 365);
    ctx.fillStyle = p.inkSecondary;
    ctx.font = `400 12px ${fontSans}`;
    ctx.fillText(stat.label, x, 392);
  });

  drawRule(ctx, 58, 418, width - 58, p.borderSubtle);

  // 5. Layered Polychrome Copperplate Wave Print (Jan..Dec)
  ctx.fillStyle = p.ink;
  ctx.font = `600 15px ${fontDisplay}`;
  ctx.fillText('全年十二月浪潮版画', 58, 448);

  if (r.busiestMonth > 0) {
    const peakLabel = `${r.busiestMonth} 月达全年峰值${r.peakWindow ? ` · ${r.peakWindow}` : ''}`;
    ctx.fillStyle = p.inkMuted;
    ctx.font = `400 12px ${fontSans}`;
    ctx.fillText(peakLabel, width - 58 - ctx.measureText(peakLabel).width, 447);
  }

  const chartLeft = 72;
  const chartRight = width - 72;
  const chartBaseY = 618;
  const waveSpanH = 136;
  const stepX = (chartRight - chartLeft) / 11;
  const monthSeries = r.monthlyTurns.some((v) => v > 0) ? r.monthlyTurns : r.monthlyActiveDays;
  const peakVal = Math.max(1, ...monthSeries);

  const crestY = (i) => (
    monthSeries[i] > 0 ? chartBaseY - 10 - (waveSpanH * monthSeries[i]) / peakVal : chartBaseY - 3
  );
  const crestAmp = (i) => (
    monthSeries[i] > 0 ? Math.min(1, (monthSeries[i] / peakVal) * 3.6) : 0
  );

  for (let i = 0; i < 12; i += 1) {
    const mx = chartLeft + i * stepX;
    ctx.beginPath();
    ctx.moveTo(mx, crestY(i) - 6);
    ctx.lineTo(mx, chartBaseY + 8);
    ctx.strokeStyle = p.borderSubtle;
    ctx.lineWidth = 0.9;
    ctx.stroke();
  }

  const waveColors = p.waveColors;
  const strandTotal = 46;
  for (let j = 0; j <= strandTotal; j += 1) {
    const q = j / strandTotal;
    const sampleY = (i) => (
      crestY(i)
      + (chartBaseY - crestY(i)) * q
      + Math.sin(i * 1.26 + q * 6) * Math.sin(q * Math.PI) * 20 * crestAmp(i)
    );
    const sampleX = (i) => (
      chartLeft + i * stepX
      + Math.sin(q * Math.PI) * (16 * Math.cos(i * 0.57 + q * 4)) * crestAmp(i)
    );
    ctx.beginPath();
    ctx.moveTo(58, sampleY(0) + 10 * crestAmp(0));
    ctx.bezierCurveTo(64, sampleY(0), sampleX(0) - 4, sampleY(0), sampleX(0), sampleY(0));
    for (let i = 1; i < 12; i += 1) {
      const midX = (sampleX(i - 1) + sampleX(i)) / 2;
      ctx.bezierCurveTo(midX, sampleY(i - 1), midX, sampleY(i), sampleX(i), sampleY(i));
    }
    ctx.strokeStyle = j === 0 ? p.accent : waveColors[Math.min(waveColors.length - 1, Math.floor(q * waveColors.length))];
    ctx.lineWidth = j === 0 ? 1.8 : (j % 6 === 0 ? 1.15 : 0.72);
    ctx.stroke();
  }

  monthSeries.forEach((val, i) => {
    const mx = chartLeft + i * stepX;
    const my = crestY(i);
    const isPeak = val > 0 && i + 1 === r.busiestMonth;
    ctx.beginPath();
    ctx.arc(mx, my, val > 0 ? (isPeak ? 3.8 : 2.6) : 2, 0, Math.PI * 2);
    ctx.fillStyle = val > 0 ? (isPeak ? p.peakDot : p.accent) : p.surface;
    ctx.fill();
    if (val === 0) {
      ctx.strokeStyle = p.inkMuted;
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    const mLabel = String(i + 1).padStart(2, '0');
    ctx.fillStyle = isPeak ? p.ink : p.inkSecondary;
    ctx.font = `${isPeak ? '600' : '400'} 10.5px ${fontMono}`;
    ctx.fillText(mLabel, mx - ctx.measureText(mLabel).width / 2, chartBaseY + 24);
  });

  drawRule(ctx, 58, 662, width - 58, p.borderSubtle);

  // 6. Clean Hairline Execution & Deliverables Ledger
  ctx.fillStyle = p.ink;
  ctx.font = `600 15px ${fontDisplay}`;
  const safeSectionPartner = truncateCanvasText(ctx, partnerName, 340);
  ctx.fillText(`协作与交付概览 · 主力搭档「${safeSectionPartner}」`, 58, 694);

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
    const y = 730 + index * 34;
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
  ctx.fillText('CatsCo · 写下时是寻常的一天，翻开时已是一年', 58, height - 58);

  const editionCode = `${r.year} LETTER · PRIVACY SAFE`;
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

// Pure-aggregate tri-fold Annual Map (1440x860 landscape or 720x1200 portrait).
// Never draws private project names, task titles, or Wiki titles.
export function drawYearReviewAtlasOnCanvas(
  canvas,
  review,
  { scale = 2, portrait = false, showDaily = false, rootEl } = {},
) {
  const r = review?.chapters instanceof Set ? review : normalizeYearReview(review);
  const p = resolveYearReviewPosterPalette(rootEl);
  const width = portrait ? 720 : 1440;
  const height = portrait ? 1200 : 860;
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;

  ctx.save();
  ctx.scale(scale, scale);

  const printInk = p.ink;
  const softInk = p.inkSecondary;
  const sea = p.secondaryAccent;
  const copper = p.peakDot;
  const fontSerif = '"Iowan Old Style", Baskerville, Georgia, "Times New Roman", "Songti SC", "STSong", "Noto Serif SC", serif';
  const fontSans = '"Inter Variable", "Noto Sans SC Variable", "PingFang SC", sans-serif';
  const fontMono = '"JetBrains Mono Variable", "SFMono-Regular", Menlo, monospace';
  const fontDisplay = p.useSerifDisplay ? fontSerif : fontSans;

  // 1. Theme-aligned tri-fold sheet stock
  ctx.fillStyle = p.atlasSurface;
  ctx.fillRect(0, 0, width, height);

  if (!portrait) {
    [364, 1076].forEach((foldX) => {
      const foldGrad = ctx.createLinearGradient(foldX - 24, 0, foldX + 24, 0);
      foldGrad.addColorStop(0, 'rgba(0, 0, 0, 0)');
      foldGrad.addColorStop(0.48, p.creaseShadow);
      foldGrad.addColorStop(0.52, p.creaseHighlight);
      foldGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = foldGrad;
      ctx.fillRect(foldX - 24, 0, 48, height);
    });
  } else {
    const foldGrad = ctx.createLinearGradient(0, 540, 0, 576);
    foldGrad.addColorStop(0, 'rgba(0, 0, 0, 0)');
    foldGrad.addColorStop(0.48, p.creaseShadow);
    foldGrad.addColorStop(0.53, p.creaseHighlight);
    foldGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = foldGrad;
    ctx.fillRect(0, 540, width, 36);
  }

  // 2. Header & Poetic Coda
  const centerX = width / 2;
  ctx.fillStyle = printInk;
  ctx.font = `500 26px ${fontDisplay}`;
  const brandTitle = `CatsCo · ${r.year} 年度全景`;
  ctx.fillText(brandTitle, centerX - ctx.measureText(brandTitle).width / 2, portrait ? 54 : 68);

  const activityCaption = r.hasDailyTurns
    ? (showDaily ? '逐日活跃分布' : '仅显示每周活跃天数')
    : '按各月已知活跃统计汇总';
  const coda = `写下时是寻常的一天，翻开时已是一年 · ${activityCaption} · 脱敏分享视图`;
  ctx.fillStyle = softInk;
  ctx.font = `400 16px ${fontSans}`;
  ctx.fillText(coda, centerX - ctx.measureText(coda).width / 2, height - (portrait ? 28 : 36));

  // 3. Center Radial Guilloche Seal
  const sealX = centerX;
  const sealY = portrait ? 306 : 432;
  const sealScale = portrait ? 0.72 : 1;

  ctx.save();
  ctx.translate(sealX, sealY);
  ctx.scale(sealScale, sealScale);

  [152, 160, 268, 296].forEach((rad) => {
    ctx.beginPath();
    ctx.arc(0, 0, rad, 0, Math.PI * 2);
    ctx.strokeStyle = p.border;
    ctx.lineWidth = 0.9;
    ctx.stroke();
  });

  const weaveColors = p.waveColors;
  const tau = Math.PI * 2;
  for (let j = 0; j < 48; j += 1) {
    const f = (tau * j) / 48;
    ctx.beginPath();
    for (let i = 0; i <= 180; i += 1) {
      const a = i / 180;
      const u = tau * a;
      const rad = 212 + 24 * Math.cos(6 * u + f) + 14 * Math.sin(12 * u - f) + 9 * Math.cos(3 * u - f);
      const px = Math.sin(u) * rad;
      const py = -Math.cos(u) * rad;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.strokeStyle = weaveColors[j % weaveColors.length];
    ctx.lineWidth = j % 8 === 0 ? 1.1 : 0.65;
    ctx.stroke();
  }

  const monthVals = r.monthlyTurns.some((v) => v > 0) ? r.monthlyTurns : r.monthlyActiveDays;
  const monthPeak = Math.max(1, ...monthVals);
  for (let m = 0; m < 12; m += 1) {
    const isTop = monthVals[m] > 0 && m + 1 === r.busiestMonth;
    for (let t = 0; t < 18; t += 1) {
      const q = (m + (t + 0.5) / 18) / 12;
      const h = 4 + (20 * monthVals[m]) / monthPeak;
      ctx.beginPath();
      ctx.moveTo(Math.sin(q * tau) * 270, -Math.cos(q * tau) * 270);
      ctx.lineTo(Math.sin(q * tau) * (270 + h), -Math.cos(q * tau) * (270 + h));
      ctx.strokeStyle = isTop ? copper : sea;
      ctx.lineWidth = 1.9;
      ctx.stroke();
    }
    const labelAngle = ((m + 0.5) / 12) * tau;
    const lx = Math.sin(labelAngle) * 314;
    const ly = -Math.cos(labelAngle) * 314 + 6;
    const mStr = String(m + 1).padStart(2, '0');
    ctx.fillStyle = isTop ? copper : softInk;
    ctx.font = `500 17px ${fontMono}`;
    ctx.fillText(mStr, lx - ctx.measureText(mStr).width / 2, ly);
  }

  const totalTurns = r.userMessages + r.partnerReplies;
  const heroStr = `${totalTurns}`;
  ctx.fillStyle = printInk;
  ctx.font = `500 72px ${fontDisplay}`;
  ctx.fillText(heroStr, -ctx.measureText(heroStr).width / 2, 8);

  const unitStr = '年度协作回合';
  ctx.font = `400 20px ${fontDisplay}`;
  ctx.fillText(unitStr, -ctx.measureText(unitStr).width / 2, 46);

  ctx.fillStyle = p.accentText;
  ctx.font = `500 15px ${fontDisplay}`;
  const archStr = r.archetype.title;
  ctx.fillText(archStr, -ctx.measureText(archStr).width / 2, 78);
  ctx.restore();

  // 4. Shared Canonical Aggregate Plates on Left & Right Wings
  const atlasModel = buildYearReviewAtlasModel(r);
  const heatmap = r.hasDailyTurns ? buildActivityHeatmapMatrix(r.year, r.dailyTurns) : null;
  const heatColors = p.heatColors;
  const maxMonthActive = Math.max(1, ...r.monthlyActiveDays);

  const drawTileArt = (tile, gx, gy) => {
    switch (tile.kind) {
      case 'heatmap': {
        const cells = showDaily ? heatmap.dailyCells : heatmap.weeklyCells;
        const step = 4.6;
        const box = 3.8;
        const startX = gx - (heatmap.totalCols * step) / 2;
        const startY = gy - 26;
        cells.forEach((cell) => {
          ctx.fillStyle = heatColors[cell.level] || heatColors[0];
          ctx.fillRect(startX + cell.col * step, startY + cell.row * step, box, box);
        });
        break;
      }
      case 'monthly-strip': {
        const startX = gx - 106;
        r.monthlyActiveDays.forEach((days, mIdx) => {
          const level = days > 0 ? Math.max(1, Math.min(5, Math.ceil((days * 5) / maxMonthActive))) : 0;
          ctx.fillStyle = heatColors[level] || heatColors[0];
          roundRect(ctx, startX + mIdx * 18, gy - 16, 14, 18, 3);
          ctx.fill();
        });
        break;
      }
      case 'ridge': {
        const startX = gx - 104;
        const baseY = gy + 10;
        ctx.beginPath();
        monthVals.forEach((v, idx) => {
          const px = startX + idx * 19;
          const py = baseY - 46 * Math.sqrt(v / monthPeak);
          if (idx === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.strokeStyle = sea;
        ctx.lineWidth = 1.6;
        ctx.stroke();
        break;
      }
      case 'sankey': {
        const bars = buildExecutionBreakdown(r.execution).slice(0, 4);
        const sum = Math.max(1, bars.reduce((a, b) => a + b.count, 0));
        let curX = gx - 105;
        const palette = p.ribbonColors;
        bars.forEach((b, idx) => {
          const bw = Math.max(12, (210 * b.count) / sum - 4);
          ctx.fillStyle = palette[idx % palette.length];
          roundRect(ctx, curX, gy - 12, bw, 14, 3);
          ctx.fill();
          curX += bw + 4;
        });
        break;
      }
      case 'deliverables': {
        for (let k = 0; k < 5; k += 1) {
          ctx.beginPath();
          ctx.arc(gx - 64 + k * 32, gy - 6, 8 + (k % 2) * 3, 0, tau);
          ctx.strokeStyle = k === 2 ? copper : sea;
          ctx.lineWidth = 1.3;
          ctx.stroke();
        }
        break;
      }
      case 'memory': {
        for (let row = 0; row < 3; row += 1) {
          for (let col = 0; col < 8; col += 1) {
            ctx.beginPath();
            ctx.arc(gx - 84 + col * 24, gy - 20 + row * 14, (row + col) % 3 === 0 ? 3.5 : 1.8, 0, tau);
            ctx.fillStyle = (row + col) % 3 === 0 ? sea : p.barMuted;
            ctx.fill();
          }
        }
        break;
      }
      case 'chain': {
        ctx.beginPath();
        ctx.moveTo(gx - 90, gy);
        ctx.bezierCurveTo(gx - 40, gy - 18, gx + 10, gy + 16, gx + 90, gy - 6);
        ctx.strokeStyle = copper;
        ctx.lineWidth = 1.3;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(gx - 90, gy, 4, 0, tau);
        ctx.fillStyle = sea;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(gx + 90, gy - 6, 4, 0, tau);
        ctx.fillStyle = copper;
        ctx.fill();
        break;
      }
      default: {
        drawRule(ctx, gx - 88, gy - 4, gx + 88, softInk);
        ctx.beginPath();
        ctx.arc(gx - 88, gy - 4, 4, 0, tau);
        ctx.fillStyle = sea;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(gx + 88, gy - 4, 4, 0, tau);
        ctx.fillStyle = copper;
        ctx.fill();
        break;
      }
    }
  };

  const tiles = atlasModel.tiles;
  const half = Math.ceil(tiles.length / 2);
  const wings = [tiles.slice(0, half), tiles.slice(half)];
  wings.forEach((list, side) => {
    list.forEach((tile, idx) => {
      const x = portrait
        ? (side === 0 ? 185 : 535)
        : (side === 0 ? 182 : 1258);
      const y = portrait
        ? 620 + idx * (510 / Math.max(1, list.length))
        : 145 + idx * (640 / Math.max(1, list.length));

      drawTileArt(tile, x, y);
      ctx.fillStyle = printInk;
      ctx.font = `500 22px ${fontDisplay}`;
      ctx.fillText(tile.title, x - 125, y + 42);

      ctx.fillStyle = softInk;
      ctx.font = `400 14px ${fontSans}`;
      ctx.fillText(truncateCanvasText(ctx, tile.caption, 250), x - 125, y + 66);
    });
  });

  ctx.restore();
  return true;
}

export function renderYearReviewAtlasBlob(review, options = {}) {
  const canvas = document.createElement('canvas');
  const ok = drawYearReviewAtlasOnCanvas(canvas, review, { scale: 2, ...options });
  if (!ok) {
    return Promise.reject(new Error('当前浏览器不支持生成年图'));
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('导出年图失败'));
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
