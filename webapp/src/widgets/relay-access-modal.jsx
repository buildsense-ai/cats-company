import UserReferralsPanel from './user-referrals-panel';
import { TidePass, TideInvite } from './tide-objects';
import { enterpriseContactUrl } from './plans/enterprise-contact';
import { openWithoutSavedAccounts } from '../utils/account-sessions';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import SlidingSegments from './sliding-segments';
import { AlertTriangle, ArrowUpRight, BadgeCheck, BadgePercent, Check, ChevronDown, Cloud, Copy, Cpu, CreditCard, ExternalLink, Gift, History, KeyRound, Percent, ReceiptText, RotateCcw, Trash2, X } from 'lucide-react';
import { api } from '../api';
import { InlineFeedback, useFeedback } from '../components/feedback-system';
import { resolvePlanOffers, salePlansForOffers } from './plans/plan-offers';
import LoadingState from './loading-state';
import CreditTopupForm from './plans/credit-topup-form';
import useModelCreditAccount, { MODEL_CREDIT_CYCLE_NOTE, MODEL_CREDIT_LEGACY_NOTICE, modelCreditIdentity, modelCreditQuotaDisplay } from './plans/use-model-credit-account';
import { restoreDialogFocus } from '../utils/use-dialog-behavior';
import {
  readStorageValue,
  writeStorageValue,
} from '../utils/storage-access';

const FALLBACK_CONFIG = {
  base_url: 'https://relay.catsco.cc',
  default_model: 'MiniMax-M2.7',
  endpoints: [
    { protocol: 'OpenAI-compatible', base_url: 'https://relay.catsco.cc/v1' },
    { protocol: 'Anthropic-compatible', base_url: 'https://relay.catsco.cc/anthropic' },
  ],
  key_hint: '访问凭证由 CatsCo 管理员发放。请妥善保存，泄露后可联系管理员撤销并重建。',
  docs_url: 'https://relay.catsco.cc',
  self_service_enabled: false,
};

const COMMERCIAL_PLAN_PRESENTATION = {
  'catsco-personal': {
    kicker: 'CATSCO PERSONAL',
    tagline: '标准任务容量',
    audience: '稳定日用 · 个人自动化',
    usageLabel: '个人版用量',
    features: [
      '云端 XiaoBa 与持续会话',
      '在授权设备、文件和工具间执行任务',
      '后台任务与主动协作',
      '个人 Skill 与使用偏好持续沉淀',
      '常规响应优先级',
      '含 1 次云托管员工创建权益',
      '云托管员工随套餐有效；到期与数据保留以单台机器自己的截止时间为准，普通机器通常保留 7 天',
    ],
  },
  'catsco-pro': {
    kicker: 'CATSCO PRO',
    tagline: '约 3 倍任务容量',
    audience: '高频使用 · 复杂工作流',
    usageLabel: '专业版用量',
    recommended: true,
    pro: true,
    features: [
      '包含个人版全部能力',
      '约为个人版 3 倍的任务容量',
      '更高并发与后台任务容量',
      '复杂任务优先获得更强执行能力',
      '高峰期更高响应优先级',
      '更宽松的公平使用边界',
      '含 1 次云托管员工创建权益',
      '云托管员工随套餐有效；到期与数据保留以单台机器自己的截止时间为准，普通机器通常保留 7 天',
    ],
  },
  'catsco-trial-3d': {
    kicker: '先感受',
    tagline: '先跑一次真实任务',
    audience: '首次体验 · 每位用户限购一次',
    usageLabel: '体验用量',
  },
  'catsco-plus-minus': {
    kicker: '轻松开始',
    tagline: '轻量日常助手',
    audience: '轻度使用 · 从体验转向月度使用',
    usageLabel: '轻量用量',
  },
  'catsco-plus': {
    kicker: '日常主力',
    tagline: '稳定日常协作',
    audience: '稳定日用 · 默认推荐',
    usageLabel: '标准用量',
    recommended: true,
  },
  'catsco-plus-plus': {
    kicker: '高频推进',
    tagline: '复杂任务与高频推进',
    audience: '个人高频 · 专业工作流',
    usageLabel: '高频用量',
  },
  'catsco-team-monthly': {
    kicker: '多人协作',
    tagline: '多人共享与并行协作',
    audience: '多人使用 · 重度协作',
    usageLabel: '团队用量',
    wide: true,
  },
  // Current team slug. Kept next to the retired `catsco-team-monthly` entry so a
  // catalogue row that still carries the old name keeps rendering.
  'catsco-team': {
    kicker: '多人协作',
    tagline: '多人共享与并行协作',
    audience: '多人使用 · 重度协作',
    usageLabel: '团队用量',
    wide: true,
  },
};

const FREE_PLAN_PRESENTATION = {
  kicker: 'CATSCO FREE',
  name: '免费版',
  tagline: '基础体验范围',
  description: '适合先体验 XiaoBa 的基础工作方式。',
  features: [
    '云端 XiaoBa 与基础会话',
    '在授权范围内尝试基础任务',
    '查看任务过程与交付结果',
  ],
};

// Which card is a renewal, which refuses a downgrade ("已包含") and which offers
// an upgrade ("升级至") is decided by the package's rung on the upgrade ladder.
//
// That rung used to be a slug→number table right here. It meant renaming or
// replacing a package silently dropped all three behaviours, a new package could
// never join the ladder, and — the reason this moved — two packages sharing a
// slug at different prices (a retired ¥399 package and a new ¥99 one) both
// reported the same rung, so a ¥399 holder could renew on the ¥99 card.
//
// The server now sends `plan_tier` with every catalogue plan: an ordinal, 0 for
// "not on the ladder" (free / internal / legacy). Presentation stays keyed by
// slug — that is copy, and losing it only falls back to the catalogue's text.
function commercialPlanTier(plan) {
  if (!plan) return 0;
  const fromCatalog = Number(plan.plan_tier);
  if (Number.isFinite(fromCatalog) && fromCatalog > 0) return fromCatalog;
  // A catalogue built before `plan_tier` existed cannot describe the ladder, so
  // a plan in that catalogue gets no upgrade behaviour rather than a guessed one.
  // Guessing is what produced the ¥399-renewed-as-¥99 bug.
  return 0;
}

function entitlementMatchesPlan(entitlement, plan) {
  if (!entitlement || !plan) return false;
  // The numeric id is the only thing that uniquely identifies a package: a slug
  // can be reused by a successor at a different price, and matching on it once
  // let a ¥399 holder be treated as a ¥99 holder. Only fall back to the slug
  // when either side has no id (older payloads, local draft offers).
  const entitlementPlanID = Number(entitlement.plan_id || 0);
  const planID = Number(plan.id || 0);
  if (entitlementPlanID > 0 && planID > 0) return entitlementPlanID === planID;
  return Boolean(entitlement.plan_slug && entitlement.plan_slug === plan.slug);
}

// The rung of what the buyer currently holds. A plan the catalogue no longer
// lists (a retired package still held by its buyers) reports 0, which simply
// means "no upgrade rules apply" — the same answer the old slug table gave for
// an unknown slug.
function activeCommercialPlanTier(entitlements, plans) {
  return entitlements.reduce((highest, entitlement) => {
    const matchedPlan = plans.find(plan => entitlementMatchesPlan(entitlement, plan));
    return Math.max(highest, commercialPlanTier(matchedPlan));
  }, 0);
}

function protocolLabel(protocol) {
  if (/anthropic/i.test(protocol)) return 'Anthropic SDK';
  if (/openai/i.test(protocol)) return 'OpenAI SDK';
  return protocol;
}

function endpointFor(config, pattern, fallbackPath) {
  const endpoint = config.endpoints?.find((item) => pattern.test(item.protocol));
  return endpoint?.base_url || `${config.base_url}${fallbackPath}`;
}

function configSnippet(config, plainKey) {
  const openAIBaseURL = endpointFor(config, /openai/i, '/v1');
  const anthropicBaseURL = endpointFor(config, /anthropic/i, '/anthropic');
  const keyLine = plainKey ? `API Key: ${plainKey}` : 'API Key: sk-…（在“我的 Key”里生成后复制）';
  return [
    'OpenAI 兼容',
    `Base URL: ${openAIBaseURL}`,
    `Model: ${config.default_model}`,
    keyLine,
    '',
    'Anthropic 兼容',
    `Base URL: ${anthropicBaseURL}`,
    `Model: ${config.default_model}`,
    keyLine,
  ].join('\n');
}

function relayStateLabel(relayKey, selfServiceEnabled, keyLoading) {
  if (!selfServiceEnabled) return '管理员发放';
  if (keyLoading) return '读取中';
  if (!relayKey) return '未生成 Key';
  if (relayKey.state === 'active') return 'Key 可用';
  if (relayKey.state === 'revoked') return 'Key 已撤销';
  if (relayKey.state === 'inactive') return 'Key 未启用';
  return relayKey.state || 'Key 可用';
}

function relayStateClass(relayKey, selfServiceEnabled) {
  if (!selfServiceEnabled || relayKey?.state === 'active') return 'active';
  return relayKey?.state || 'inactive';
}

function formatTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

function formatShortDate(value) {
  if (!value) return '长期有效';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' });
}

function formatShortDateTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatPriceFen(value) {
  return `¥${formatPriceAmountFen(value)}`;
}

function formatPriceAmountFen(value) {
  return (Number(value || 0) / 100).toLocaleString('zh-CN', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

function formatModelCreditPoints(units) {
  const points = Number(units || 0) / 1_000_000;
  return points.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}

function commercialPlanPresentation(plan) {
  const base = COMMERCIAL_PLAN_PRESENTATION[plan?.slug] || {
    kicker: plan?.sale_state === 'test' ? '内测套餐' : '协作套餐',
    tagline: plan?.name || '稳定协作',
    audience: `${Number(plan?.duration_days || 30)} 天有效`,
    usageLabel: '套餐用量',
  };
  const units = Number(plan?.model_credit_units || 0);
  return {
    ...base,
    highlights: units > 0 ? [
      { kind: 'capacity', label: '月额度', value: formatModelCreditPoints(units), unit: 'credit' },
      { kind: 'discount', label: '模型调用优惠', value: Number(plan.plan_tier) === 3 ? '9 折' : '无优惠' },
    ] : [],
  };
}
function commercialUsageTextForUser(plan, presentation) {
  const units = Number(plan?.model_credit_units || 0);
  const points = units > 0 ? ` · ${formatModelCreditPoints(units)} credit` : '';
  // 结转是当前已确认规则：有效期内未用月额度并进下一期，到期未用部分冻结、续费解锁。
  return units > 0 ? `月额度${points} · 有效期内未用额度结转` : `${presentation?.usageLabel || '套餐用量'} · ${Number(plan?.duration_days || 30)} 天有效`;
}

function commercialPlanCycle(plan) {
  const durationDays = Number(plan?.duration_days || 30);
  if (durationDays === 3) return '/ 3天';
  if (durationDays === 30) return '/ 月';
  return `/ ${durationDays}天`;
}

function commercialOrderStatus(status) {
  return {
    created: '创建中',
    pending: '待支付',
    paid: '支付成功',
    fulfilled: '已生效',
    closed: '已关闭',
    failed: '创建失败',
    refunding: '退款中',
    refunded: '已退款',
    cancelled: '已取消',
  }[status] || status || '未知状态';
}

function commercialOrderTone(status) {
  if (status === 'fulfilled') return 'success';
  if (['created', 'pending', 'paid', 'refunding'].includes(status)) return 'pending';
  if (status === 'refunded') return 'refunded';
  return 'muted';
}

function commercialOrderEventTime(order) {
  if (order?.status === 'fulfilled') return order.fulfilled_at || order.paid_at || order.updated_at;
  if (order?.status === 'paid') return order.paid_at || order.updated_at;
  if (order?.status === 'closed') return order.closed_at || order.updated_at;
  if (order?.status === 'refunded') return order.refunded_at || order.updated_at;
  if (order?.status === 'failed') return order.failed_at || order.updated_at;
  return order?.updated_at || order?.created_at;
}

function commercialOrderEventLabel(order) {
  if (order?.status === 'fulfilled' && order.fulfilled_at) return '生效时间';
  if (['fulfilled', 'paid'].includes(order?.status) && order.paid_at) return '支付时间';
  if (order?.status === 'closed' && order.closed_at) return '关闭时间';
  if (order?.status === 'refunded' && order.refunded_at) return '退款时间';
  if (order?.status === 'failed' && order.failed_at) return '失败时间';
  return '最近更新时间';
}

function updateCommercialOrder(orders, order) {
  const current = orders || [];
  return current.some(item => item.order_no === order.order_no)
    ? current.map(item => item.order_no === order.order_no ? order : item)
    : [order, ...current];
}

function commercialOrderCountdown(order, now = Date.now()) {
  if (!order?.expires_at || !['created', 'pending'].includes(order.status)) return '';
  const expiresAt = new Date(order.expires_at).getTime();
  if (!Number.isFinite(expiresAt)) return '';
  const remainingSeconds = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  if (remainingSeconds <= 0) return '已到期，正在确认';
  const minutes = Math.floor(remainingSeconds / 60);
  const seconds = remainingSeconds % 60;
  return `剩余 ${minutes}:${String(seconds).padStart(2, '0')}`;
}

function newCommercialClientRequestID() {
  const random = globalThis.crypto?.randomUUID?.().replaceAll('-', '') || Math.random().toString(36).slice(2);
  return `order_${Date.now()}_${random}`.slice(0, 64);
}

const COMMERCIAL_PAYMENT_REQUEST_STORAGE_KEY = 'catsco_commercial_payment_request_ids_v1';

function commercialClientRequestIDValid(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{7,63}$/.test(value);
}

function loadCommercialPaymentRequestIDs() {
  try {
    const parsed = JSON.parse(readStorageValue(COMMERCIAL_PAYMENT_REQUEST_STORAGE_KEY, 'sessionStorage') || '{}');
    const freshAfter = Date.now() - (30 * 60 * 1000);
    return new Map(Object.entries(parsed).flatMap(([key, value]) => {
      const id = typeof value === 'string' ? value : value?.id;
      const createdAt = typeof value === 'string' ? Date.now() : Number(value?.created_at || 0);
      return key && commercialClientRequestIDValid(id) && createdAt >= freshAfter ? [[key, id]] : [];
    }));
  } catch {
    return new Map();
  }
}

function saveCommercialPaymentRequestIDs(requestIDs) {
  try {
    writeStorageValue(
      COMMERCIAL_PAYMENT_REQUEST_STORAGE_KEY,
      JSON.stringify(Object.fromEntries(
        [...requestIDs].map(([key, id]) => [key, { id, created_at: Date.now() }]),
      )),
      'sessionStorage',
    );
  } catch {
    // In-memory idempotency still applies when storage is unavailable.
  }
}

function commercialOrderRequestKey(order) {
  return `${order.kind === 'credit_topup' ? `credit_topup:${order.amount_fen}` : order.plan_id}:${order.channel}`;
}

function reconcileCommercialPaymentRequestIDs(requestIDs, orders) {
  const activeKeys = new Set((orders || []).filter((order) => ['created', 'pending'].includes(order?.status)).map(
    commercialOrderRequestKey,
  ));
  const terminalKeys = new Set((orders || []).filter((order) => (
    (order?.plan_id || order?.kind === 'credit_topup') && order?.channel && !['created', 'pending'].includes(order.status)
  )).map(commercialOrderRequestKey));
  let changed = false;
  for (const key of requestIDs.keys()) {
    if (!activeKeys.has(key) && terminalKeys.has(key)) {
      requestIDs.delete(key);
      changed = true;
    }
  }
  if (changed) saveCommercialPaymentRequestIDs(requestIDs);
}

function clearCommercialPaymentRequestIDForOrder(requestIDs, order) {
  if ((!order?.plan_id && order?.kind !== 'credit_topup') || !order?.channel) return;
  if (requestIDs.delete(commercialOrderRequestKey(order))) {
    saveCommercialPaymentRequestIDs(requestIDs);
  }
}

function formatPercent(value) {
  const number = Number(value || 0);
  if (!Number.isFinite(number)) return '0%';
  return `${Math.max(0, number).toFixed(number > 0 && number < 1 ? 2 : 1).replace(/\.0$/, '')}%`;
}

function modelServiceKeyName(name) {
  const value = String(name || '').trim();
  if (!value || /^catsco\s+(?:relay|模型服务)\s+key$/i.test(value)) return 'CatsCo API Key';
  return value;
}

function summarizeCommercial(summary) {
  const packages = activeEntitlements(summary);
  if (!packages.length) return '当前没有有效套餐';
  const expiry = nearestPackageExpiry(packages);
  const expiryText = expiry ? `${formatShortDate(expiry)} 到期` : '长期有效';
  return `${activePackageName(packages)} · ${expiryText}`;
}


function activeEntitlements(summary) {
  return (summary?.entitlements || []).filter((item) => item.state === 'active');
}

function activePackageName(packages) {
  const names = [...new Set((packages || [])
    .map((item) => String(item?.plan_name || item?.plan_slug || '').trim())
    .filter(Boolean))];
  if (!names.length) return '尚未开通套餐';
  if (names.length === 1) return names[0];
  return `${names[0]} 等 ${names.length} 个套餐`;
}

function commercialAccountState(commercial, packages) {
  if ((packages || []).length > 0) return { label: '当前有效', className: 'active' };
  if (!commercial) return { label: '暂不可用', className: 'neutral' };
  if (commercial?.enabled) return { label: '尚未开通', className: 'neutral' };
  return { label: '未开放', className: 'inactive' };
}

function handleTabListKeyDown(event) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  const tabs = [...event.currentTarget.querySelectorAll('[role="tab"]:not(:disabled)')];
  if (!tabs.length) return;
  const currentIndex = tabs.indexOf(document.activeElement);
  let nextIndex = currentIndex;
  if (event.key === 'Home') nextIndex = 0;
  if (event.key === 'End') nextIndex = tabs.length - 1;
  if (event.key === 'ArrowLeft') nextIndex = (Math.max(currentIndex, 0) - 1 + tabs.length) % tabs.length;
  if (event.key === 'ArrowRight') nextIndex = (Math.max(currentIndex, -1) + 1) % tabs.length;
  event.preventDefault();
  tabs[nextIndex].focus();
  tabs[nextIndex].click();
}

function commercialEntitlementSourceLabel(source) {
  return ({
    order: '支付购买',
    invite: '邀请码兑换',
    trial: '体验领取',
    manual: '管理员发放',
  })[String(source || '').trim()] || '套餐发放';
}

function resetDurationLabel(value) {
  const raw = String(value || '').trim();
  if (!raw) return '重置周期未同步';
  const match = raw.match(/^(\d+)([dDwWmMyY])$/);
  if (!match) return `按 ${raw} 重置`;
  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  if (amount === 1) {
    const oneUnitLabel = {
      d: '每天重置',
      w: '每周重置',
      m: '每月重置',
      y: '每年重置',
    }[unit];
    if (oneUnitLabel) return oneUnitLabel;
  }
  const unitLabel = {
    d: '天',
    w: '周',
    m: '个月',
    y: '年',
  }[unit] || '';
  return `每 ${amount} ${unitLabel}重置`;
}

function addResetDuration(lastReset, duration) {
  const date = new Date(lastReset || '');
  if (Number.isNaN(date.getTime())) return null;
  const match = String(duration || '').trim().match(/^(\d+)([dDwWmMyY])$/);
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  const next = new Date(date.getTime());
  if (unit === 'd') next.setDate(next.getDate() + amount);
  if (unit === 'w') next.setDate(next.getDate() + amount * 7);
  if (unit === 'm') next.setMonth(next.getMonth() + amount);
  if (unit === 'y') next.setFullYear(next.getFullYear() + amount);
  return next.toISOString();
}

function usageResetInfo(summary) {
  if (typeof summary === 'undefined') {
    return {
      title: '额度周期读取中',
      detail: '等待后台同步',
      note: '同步后会显示当前额度周期、上次重置和预计下次重置时间。',
    };
  }
  if (!summary) {
    return {
      title: '额度周期未同步',
      detail: '暂未拿到用量数据',
      note: '当前暂未拿到额度周期；套餐到期时间仍以上方套餐为准。',
    };
  }
  if (summary.source === 'custom' || summary.status === 'custom') {
    return {
      title: '自定义模型',
      detail: '不使用 CatsCo 套餐额度',
      note: '自定义模型的额度和重置时间由你自己的服务商决定。',
    };
  }
  const label = resetDurationLabel(summary.reset_duration);
  const lastReset = formatShortDateTime(summary.last_reset);
  const nextReset = formatShortDateTime(addResetDuration(summary.last_reset, summary.reset_duration));
  if (!summary.reset_duration && !summary.last_reset) {
    return {
      title: '额度周期读取中',
      detail: '等待后台同步',
      note: '同步后会显示当前额度周期、上次重置和预计下次重置时间。',
    };
  }
  return {
    title: label,
    detail: nextReset ? `下次 ${nextReset}` : '重置时间同步中',
    note: lastReset
      ? `当前显示的是本周期额度；上次重置 ${lastReset}，不是自然月。`
      : '当前显示的是本周期额度；重置时间同步中，不影响当前额度使用。',
  };
}

function currentQuotaDisplay(summary, commercialEnabled) {
  if (typeof summary === 'undefined') {
    return {
      className: 'loading',
      model: '共享额度池',
      title: '套餐总额度',
      meta: '正在读取总用量',
      detail: '等待后台同步',
      percent: 0,
      note: '套餐内模型共用这一额度池，并按各自倍率扣减。',
    };
  }
  if (!summary) {
    return {
      className: 'inactive',
      model: '共享额度池',
      title: '套餐总额度',
      meta: commercialEnabled ? '总用量暂未同步' : '暂未开通套餐',
      detail: commercialEnabled ? '暂无用量数据' : '购买或兑换后显示',
      percent: 0,
      note: commercialEnabled
        ? '总用量由模型服务汇总，可能延迟几分钟刷新。'
        : '自定义模型不消耗 CatsCo 套餐额度。',
    };
  }

  if (summary.quota_configured !== true) {
    return {
      className: 'inactive',
      model: '共享额度池',
      title: '套餐总额度',
      meta: '总额度待同步',
      detail: '等待套餐额度同步',
      percent: 0,
      note: '套餐额度同步后，这里会显示总剩余额度和本周期总用量。',
    };
  }
  const rawPercent = Number(summary.percent || 0);
  const percent = Math.min(100, Math.max(0, rawPercent));
  const remainingPercent = Math.max(0, Number(summary.remaining_percent ?? (100 - percent)));
  const overLimit = summary.status === 'over_limit';
  const high = !overLimit && (summary.status === 'high' || percent >= 90);
  const usedLabel = overLimit ? '已用 100%+' : `已用 ${formatPercent(percent)}`;
  const remainingLabel = overLimit ? '剩余 0%' : `剩余 ${formatPercent(remainingPercent)}`;
  return {
    className: overLimit ? 'danger' : high ? 'warning' : 'active',
    model: '共享额度池',
    title: overLimit ? '套餐额度已超额' : high ? '套餐额度接近上限' : '套餐总额度',
    meta: usedLabel,
    detail: remainingLabel,
    percent,
      note: overLimit
      ? '套餐总额度已用完，后续调用将暂停；请等待额度重置或联系管理员。'
      : '所有模型共享总额度，按模型倍率扣减，数据可能延迟。',
  };
}

function nearestPackageExpiry(packages) {
  const dates = packages
    .map((item) => new Date(item.expires_at || '').getTime())
    .filter((time) => Number.isFinite(time));
  if (!dates.length) return '';
  return new Date(Math.min(...dates)).toISOString();
}

function paymentChannelLabel(channels, channel) {
  const configured = channels.find(item => item.id === channel)?.label;
  if (configured) return configured;
  if (channel === 'alipay_page') return '支付宝支付';
  if (channel === 'test') return '灰度测试支付';
  return '在线支付';
}

function extractPlainRelayKey(data) {
  const key = data?.key;
  const candidates = typeof key === 'string'
    ? [key]
    : [
        key?.key,
        key?.value,
        key?.plain_key,
        key?.api_key,
        key?.token,
        data?.plain_key,
        data?.api_key,
        data?.token,
        data?.key_value,
      ];
  const value = candidates.find(item => typeof item === 'string' && item.trim().startsWith('sk-bf-'));
  return value ? value.trim() : '';
}

function CommercialPlanCards({
  salePlans,
  hasCurrentCommercialPlans,
  activeOfficialPlanTier,
  activePackages,
  openOrders,
  paymentChannel,
  paymentChannels,
  paymentLoading,
  onOpenOrder,
  onSelectPlan,
  compact = false,
  className = '',
  showFreePlan = true,
  presentationOverrides = {},
}) {
  return (
    <div className={`relay-access-plan-list${hasCurrentCommercialPlans ? ' current-catalog' : ''}${className ? ` ${className}` : ''}`}>
      {hasCurrentCommercialPlans && showFreePlan && (
        <article className="relay-access-plan-row official free">
          <div className="relay-access-plan-heading">
            <span className="relay-access-plan-kicker">{FREE_PLAN_PRESENTATION.kicker}</span>
          </div>
          <strong className="relay-access-plan-name">{FREE_PLAN_PRESENTATION.name}</strong>
          <div className="relay-access-plan-price">
            <span className="relay-access-plan-currency">¥</span>
            <strong>0</strong>
            <span>/ 月</span>
          </div>
          <span className="relay-access-plan-tagline">{FREE_PLAN_PRESENTATION.tagline}</span>
          <p>{FREE_PLAN_PRESENTATION.description}</p>
          <div className="relay-access-plan-action">
            <button type="button" className="secondary" disabled>无需购买</button>
          </div>
          <div className="relay-access-plan-divider" />
          <span className="relay-access-plan-includes">包含</span>
          <ul className="relay-access-plan-features">
            {FREE_PLAN_PRESENTATION.features.map(feature => (
              <li key={feature}><Check size={14} />{feature}</li>
            ))}
          </ul>
        </article>
      )}
      {salePlans.map((plan) => {
        const catalogPresentation = commercialPlanPresentation(plan);
        const presentationOverride = !plan.useCatalogPresentation ? presentationOverrides[plan.slug] : null;
        const isOriginalPersonalPlan = ['catsco-basic', 'catsco-standard', 'catsco-advanced'].includes(plan.slug);
        const presentation = {
          ...catalogPresentation,
          ...presentationOverride,
          highlights: (isOriginalPersonalPlan || Number(plan.model_credit_units) > 0)
            ? catalogPresentation.highlights
            : (presentationOverride?.highlights || catalogPresentation.highlights),
        };
        const planTier = commercialPlanTier(plan);
        const isActivePlan = planTier > 0
          ? activeOfficialPlanTier === planTier
          : activePackages.some(item => entitlementMatchesPlan(item, plan));
        const isIncludedPlan = planTier > 0 && activeOfficialPlanTier > planTier;
        const isUpgradePlan = planTier > activeOfficialPlanTier && activeOfficialPlanTier > 0;
        const purchaseBlocked = isIncludedPlan;
        const pendingOrder = purchaseBlocked || plan.catalogUnavailable ? null : openOrders.find(order => order.plan_id === plan.id && order.channel === paymentChannel);
        return (
          <article
            className={`relay-access-plan-row${hasCurrentCommercialPlans ? ' official' : ''}${presentation.recommended ? ' recommended' : ''}${presentation.pro ? ' pro' : ''}${presentation.wide ? ' wide' : ''}${presentation.highlights?.length ? ' has-highlights' : ''}${presentation.creditPlan ? ' credit-plan' : ''}`}
            key={plan.id}
          >
            <div className="relay-access-plan-heading">
              <span className="relay-access-plan-kicker">{presentation.kicker}</span>
              {presentation.recommended && <span className="relay-access-plan-badge">推荐</span>}
            </div>
            <strong className="relay-access-plan-name">{plan.name}</strong>
            <div className="relay-access-plan-price">
              {hasCurrentCommercialPlans && !presentation.creditPlan && <span className="relay-access-plan-currency">¥</span>}
              <strong>{hasCurrentCommercialPlans ? formatPriceAmountFen(plan.price_fen) : formatPriceFen(plan.price_fen)}</strong>
              <span>{commercialPlanCycle(plan)}</span>
              {presentation.originalPriceFen > plan.price_fen && <del className="relay-access-plan-original-price" aria-label={`原价 ${formatPriceAmountFen(presentation.originalPriceFen)} 元每月`}>{formatPriceAmountFen(presentation.originalPriceFen)}</del>}
            </div>
            {presentation.tagline != null && <span className="relay-access-plan-tagline">{presentation.tagline}</span>}
            <p>{plan.description || `${plan.duration_days} 天有效`}</p>
            {!compact && <em>{commercialUsageTextForUser(plan, presentation)}</em>}
            {!compact && <span className="relay-access-plan-audience">适合：{presentation.audience}</span>}
            <div className="relay-access-plan-action">
              <button
                type="button"
                onClick={() => (pendingOrder ? onOpenOrder(pendingOrder) : onSelectPlan(plan))}
                disabled={!paymentChannel || plan.catalogUnavailable || Boolean(paymentLoading) || purchaseBlocked}
              >
                <CreditCard size={15} />
                {isIncludedPlan ? '已包含' : plan.catalogUnavailable
                  ? '暂未开放购买'
                  : !paymentChannel ? '暂无可用支付通道'
                  : isActivePlan
                  ? '续费'
                  : paymentLoading === `create:${plan.id}`
                      ? '创建中…'
                      : paymentChannels.length === 0
                        ? '暂未开放'
                        : pendingOrder?.status === 'paid'
                          ? '查看进度'
                          : pendingOrder
                            ? '继续支付'
                            : isUpgradePlan
                              ? `升级至${plan.name}`
                              : presentation.actionLabel || (hasCurrentCommercialPlans ? `选择${plan.name}` : '购买')}
              </button>
            </div>
            {presentation.highlights?.length > 0 && (
              <dl className="relay-access-plan-highlights">
                {presentation.highlights.map(highlight => {
                  const Icon = highlight.kind === 'discount' ? BadgePercent : highlight.kind === 'rate' ? Percent : highlight.kind === 'cloud' ? Cloud : Cpu;
                  return <div key={highlight.label}>
                    <dt><Icon size={17} aria-hidden="true" />{highlight.label}</dt>
                    <dd>{highlight.value}{highlight.unit && <span>{highlight.unit}</span>}</dd>
                    {highlight.detail && <small>{highlight.detail}</small>}
                  </div>;
                })}
              </dl>
            )}
            {Array.isArray(presentation.features) && presentation.features.length > 0 && (
              <>
                <div className="relay-access-plan-divider" />
                {presentation.featuresLabel !== false && <span className="relay-access-plan-includes">{presentation.featuresLabel || '包含'}</span>}
                <ul className="relay-access-plan-features">
                  {presentation.features.map(feature => {
                    const label = typeof feature === 'string' ? feature : feature.label;
                    return (
                      <li key={label} className={feature.emphasis ? 'relay-access-plan-feature-inherited' : undefined}>
                        <Check size={14} aria-hidden="true" />
                        {typeof feature === 'string' ? label : (
                          <div>
                            <span>{label}</span>
                            {feature.details?.length > 0 && (
                              <ul className="relay-access-plan-feature-details">
                                {feature.details.map(detail => <li key={detail}>{detail}</li>)}
                              </ul>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
            {presentation.note && <p className="relay-access-plan-footnote">{presentation.note}</p>}
          </article>
        );
      })}
    </div>
  );
}

function EnterprisePlanCard() {
  return (
    <section className="relay-access-enterprise-card" aria-labelledby="relay-access-enterprise-title">
      <div className="relay-access-enterprise-intro">
        <span>企业服务</span>
        <h3 id="relay-access-enterprise-title">Business Start</h3>
        <p>帮助一个团队或一个明确业务场景真正开始使用 AI 员工，不是单纯出售企业账号。</p>
        <div className="relay-access-enterprise-price">
          <span>¥</span>
          <strong>4,999</strong>
          <small>/ 月起</small>
        </div>
        <a href={enterpriseContactUrl()} target="_blank" rel="noopener noreferrer">
          咨询企业落地
          <ArrowUpRight size={16} />
        </a>
      </div>
      <div className="relay-access-enterprise-scope">
        <div>
          <span>基础服务范围</span>
          <h4>从环境准备到首个场景上线</h4>
        </div>
        <ul>
          {[
            '企业使用环境的基础配置、账号与运行检查',
            '面向负责人和实际使用者的启动培训',
            '梳理一个边界清晰、可验证的首批业务场景',
            '初始化约定范围内的首批 Skill',
            '上线初期反馈处理与约定范围内的小幅调整',
          ].map(item => (
            <li key={item}><Check size={16} />{item}</li>
          ))}
        </ul>
        <div className="relay-access-enterprise-custom">
          <strong>高级企业服务需另行咨询</strong>
          <p>多部门流程改造、复杂系统集成、专属数据治理、私有化、安全合规、长期驻场和大规模 Skill 开发，均按范围与交付结果单独确认。</p>
        </div>
      </div>
    </section>
  );
}

export default function RelayAccessModal({ visuals, tide = false, onClose, initialPlanSlug = '', initialPlanChooserOpen = false, showFreePlan = true, planPresentationOverrides = {}, teamPlanContent = null, enterprisePlanContent = null, planChooserNote = '', planOffers = null, planChooserOffers = null, personalPlanExcludedSlugs = [], returnFocusRef }) {
  const feedback = useFeedback();
  const [config, setConfig] = useState(FALLBACK_CONFIG);
  const [relayKey, setRelayKey] = useState(null);
  const [plainKey, setPlainKey] = useState('');
  const [loading, setLoading] = useState(true);
  const [keyLoading, setKeyLoading] = useState(false);
  const [keyError, setKeyError] = useState(false);
  const [ordersState, setOrdersState] = useState('loading');
  const [ordersRevision, setOrdersRevision] = useState(0);
  const handledPlan = useRef('');
  const [actionLoading, setActionLoading] = useState('');
  const [commercial, setCommercial] = useState(null);
  const [commercialCatalog, setCommercialCatalog] = useState(null);
  const [commercialOrders, setCommercialOrders] = useState([]);
  const [commercialView, setCommercialView] = useState('plans');
  const [orderFilter, setOrderFilter] = useState('all');
  const [showAllOrders, setShowAllOrders] = useState(false);
  const [paymentChannel, setPaymentChannel] = useState('');
  const [purchasePlan, setPurchasePlan] = useState(null);
  const [checkoutOrder, setCheckoutOrder] = useState(null);
  const [checkoutInOrderHistory, setCheckoutInOrderHistory] = useState(false);
  const [checkoutClock, setCheckoutClock] = useState(Date.now());
  const [paymentLoading, setPaymentLoading] = useState('');
  const [planChooserOpen, setPlanChooserOpen] = useState(initialPlanChooserOpen);
  const [planChooserAudience, setPlanChooserAudience] = useState('personal');
  const [paymentPollError, setPaymentPollError] = useState('');
  const [trialLoading, setTrialLoading] = useState(false);
  const [currentUsage, setCurrentUsage] = useState(undefined);
  const [usageRevision, setUsageRevision] = useState(0);
  const [inviteCode, setInviteCode] = useState('');
  const [inviteLoading, setInviteLoading] = useState(false);
  const [error, setError] = useState('');
  const [warning, setWarning] = useState('');
  const [copied, setCopied] = useState('');
  const paymentRequestIDs = useRef(loadCommercialPaymentRequestIDs());
  const purchaseSubmittingRef = useRef(false);
  const purchaseConfirmRef = useRef(null);
  const purchaseFromChooserRef = useRef(false);
  const checkoutRef = useRef(null);
  const modalRef = useRef(null);
  const closeButtonRef = useRef(null);
  const restoreFocusRef = useRef(null);
  const planChooserRef = useRef(null);
  const chooserCloseRef = useRef(null);
  const chooserOpenerRef = useRef(null);

  useEffect(() => {
    restoreFocusRef.current = document.activeElement;
    const focusTimer = window.setTimeout(() => {
      if (!planChooserRef.current && !purchaseConfirmRef.current) {
        modalRef.current?.querySelector('#relay-access-dialog-title')?.focus({ preventScroll: true });
      }
    }, 0);
    return () => {
      window.clearTimeout(focusTimer);
      restoreDialogFocus(restoreFocusRef.current, returnFocusRef);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const requestOptions = { signal: controller.signal, timeoutMs: 20_000 };
    async function loadConfig() {
      setError('');
      let nextConfig = FALLBACK_CONFIG;
      try {
        const data = await api.getRelayConfig(requestOptions);
        nextConfig = {
          ...FALLBACK_CONFIG,
          ...data,
          endpoints: Array.isArray(data.endpoints) && data.endpoints.length > 0
            ? data.endpoints
            : FALLBACK_CONFIG.endpoints,
        };
        if (!cancelled) setConfig(nextConfig);
      } catch (err) {
        if (!cancelled && err.code !== 'REQUEST_ABORTED') {
          console.warn('Failed to load relay config:', err);
          setError('配置读取失败，已显示默认配置');
        }
      }
      if (nextConfig.self_service_enabled) {
        try {
          setKeyLoading(true);
          const keyData = await api.getRelayKey(requestOptions);
          if (!cancelled) setRelayKey(keyData.key || null);
        } catch {
          if (!cancelled) setKeyError(true);
        } finally {
          if (!cancelled) setKeyLoading(false);
        }
      }
    }
    loadConfig();
    Promise.allSettled([api.getRelayCommercial(requestOptions), api.getCommercialCatalog(requestOptions)])
      .then(([entitlements, catalog]) => {
        if (cancelled) return;
        if (entitlements.status === 'fulfilled') setCommercial(entitlements.value);
        if (catalog.status === 'fulfilled') {
          setCommercialCatalog(catalog.value);
          setPaymentChannel(catalog.value?.channels?.[0]?.id || '');
        } else {
          setError('套餐目录读取失败，请稍后重试。');
        }
        setLoading(false);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setOrdersState('loading');
    api.getCommercialOrders('', { signal, timeoutMs: 20_000 }).then(data => {
      if (signal.aborted) return;
      if (!Array.isArray(data?.orders)) throw new Error('Invalid order list');
      const orders = data.orders;
      setCommercialOrders(orders);
      reconcileCommercialPaymentRequestIDs(paymentRequestIDs.current, orders);
      setOrdersState('ready');
      if (!initialPlanSlug && !ordersRevision) {
        setCheckoutOrder(current => current || orders.find(order => ['created', 'pending', 'paid'].includes(order.status)) || null);
      }
    }).catch(() => {
      if (!signal.aborted) setOrdersState('failed');
    });
    return () => controller.abort();
  }, [ordersRevision]);

  // Public pricing links can carry a plan slug through the authenticated
  // workspace. Selecting it here keeps the user on the real payment flow
  // without exposing credentials or creating an order from the public site.
  //
  // The marketing site's short names are mapped to the slug of whichever
  // package currently occupies that rung, rather than to a fixed slug: the
  // points that held `personal` / `pro` were retired at ¥399 / ¥799 and replaced
  // by a new line, so a hard-coded mapping would send a reader of the old
  // pricing page to a package that is no longer sold.
  useEffect(() => {
    const requestedSlug = String(initialPlanSlug || '').trim();
    if (!requestedSlug || handledPlan.current === requestedSlug || !Array.isArray(commercialCatalog?.plans)) return;
    handledPlan.current = requestedSlug;
    if (purchasePlan) return;
    const availablePlans = planOffers
      ? salePlansForOffers(planOffers, commercialCatalog.plans, commercialCatalog.enabled === true)
      : commercialCatalog.plans;
    const legacyAliasRung = { personal: 2, pro: 3 }[requestedSlug] || 0;
    const slug = legacyAliasRung
      ? availablePlans.find((item) => commercialPlanTier(item) === legacyAliasRung)?.slug
      : requestedSlug;
    if (!slug) {
      setPlanChooserOpen(true);
      return;
    }
    const plan = availablePlans.find((item) => String(item?.slug || '') === slug);
    const activeTier = activeCommercialPlanTier(activeEntitlements(commercial?.summary), availablePlans);
    if (plan && commercialPlanTier(plan) > 0 && commercialPlanTier(plan) < activeTier) {
      setPlanChooserOpen(true);
      return;
    }
    if (plan) setPurchasePlan(plan);
    else setPlanChooserOpen(true);
  }, [commercialCatalog?.plans, commercialCatalog?.enabled, commercial?.summary, initialPlanSlug, purchasePlan, planOffers]);

  const snippet = useMemo(() => configSnippet(config, plainKey), [config, plainKey]);
  const stateText = keyError ? '读取失败' : relayStateLabel(relayKey, config.self_service_enabled, keyLoading);
  const stateClass = relayStateClass(relayKey, config.self_service_enabled);

  const copyText = async (key, text) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      window.setTimeout(() => setCopied(''), 1400);
    } catch (err) {
      setError('复制失败，请手动复制');
    }
  };

  const openRelayPortal = async () => {
    const portalWindow = openWithoutSavedAccounts('about:blank');
    if (portalWindow) {
      portalWindow.document.title = '正在打开开发者接入';
    }
    const navigatePortal = (url) => {
      if (portalWindow) {
        portalWindow.location.href = url;
        return;
      }
      window.open(url, '_blank', 'noopener,noreferrer');
    };

    setActionLoading('portal');
    setError('');
    try {
      const session = await api.createRelaySession();
      if (session?.url) {
        navigatePortal(session.url);
        return;
      }
      throw new Error('开发者接入登录链接生成失败');
    } catch (err) {
      const fallback = config.docs_url || config.base_url || FALLBACK_CONFIG.docs_url;
      setError(err.message || '自动登录开发者接入失败，已打开普通页面');
      navigatePortal(fallback);
    } finally {
      setActionLoading('');
    }
  };

  const applyKeyResponse = (data) => {
    const nextKey = data?.key || null;
    setRelayKey(nextKey);
    setPlainKey(extractPlainRelayKey(data));
  };

  const createKey = async () => {
    setActionLoading('create');
    setError('');
    setPlainKey('');
    try {
      applyKeyResponse(await api.createRelayKey());
    } catch (err) {
      setError(err.message || '生成 Key 失败');
    } finally {
      setActionLoading('');
    }
  };

  const rotateKey = async () => {
    const confirmed = await feedback.confirm({
      title: '重新生成 Key？',
      message: '重新生成后，旧 Key 会立即失效，使用旧 Key 的客户端需要重新配置。',
      confirmLabel: '重新生成',
      tone: 'danger',
    });
    if (!confirmed) return;
    setActionLoading('rotate');
    setError('');
    setPlainKey('');
    try {
      applyKeyResponse(await api.rotateRelayKey());
      feedback.notify({ tone: 'success', message: 'Key 已重新生成' });
    } catch (err) {
      setError(err.message || '重新生成 Key 失败');
    } finally {
      setActionLoading('');
    }
  };

  const revealKey = async () => {
    setActionLoading('reveal');
    setError('');
    try {
      const data = await api.revealRelayKey();
      applyKeyResponse(data);
      const revealed = extractPlainRelayKey(data);
      if (revealed) {
        await copyText('plain-key', revealed);
      }
    } catch (err) {
      setError(err.message || '显示 Key 失败');
    } finally {
      setActionLoading('');
    }
  };

  const revokeKey = async () => {
    const confirmed = await feedback.confirm({
      title: '撤销当前 Key？',
      message: '撤销后，当前 Key 会立即失效。',
      confirmLabel: '撤销 Key',
      tone: 'danger',
    });
    if (!confirmed) return;
    setActionLoading('revoke');
    setError('');
    try {
      await api.revokeRelayKey();
      setRelayKey(null);
      setPlainKey('');
      feedback.notify({ tone: 'success', message: 'Key 已撤销' });
    } catch (err) {
      setError(err.message || '撤销 Key 失败');
    } finally {
      setActionLoading('');
    }
  };

  const busy = Boolean(actionLoading);
  const commercialSummary = commercial?.summary;
  const commercialEnabled = commercial?.enabled === true && commercialSummary;
  const commercialEnforced = commercial?.enforce_enabled === true;
  const catalogPlans = Array.isArray(commercialCatalog?.plans) ? commercialCatalog.plans : [];
  // The approved chooser layout is independent of checkout availability.
  // Empty or gated catalogues keep the same cards; catalogue resolution still
  // decides whether a card can create an order.
  const hasCurrentCommercialPlans = Boolean(planOffers) || catalogPlans.some(plan => commercialPlanTier(plan) > 0);
  const salePlans = planOffers ? salePlansForOffers(planOffers, catalogPlans, commercialCatalog?.enabled === true) : catalogPlans;
  const personalCatalogPlans = catalogPlans.filter(plan => !personalPlanExcludedSlugs.includes(plan.slug));
  const personalSalePlans = planChooserOffers
    ? resolvePlanOffers(planChooserOffers, personalCatalogPlans, commercialCatalog?.enabled === true)
    : planOffers
    ? salePlansForOffers(planOffers, personalCatalogPlans, commercialCatalog?.enabled === true)
    : personalCatalogPlans;
  const allSalePlansAreMonthly = salePlans.length > 0 && salePlans.every(
    plan => Number(plan?.duration_days || 30) === 30,
  );
  const paymentChannels = Array.isArray(commercialCatalog?.channels) ? commercialCatalog.channels : [];
  const topupAvailable = paymentChannels.some(channel => channel.id === 'alipay_page');
  const checkoutPaymentLabel = paymentChannelLabel(paymentChannels, checkoutOrder?.channel);
  const activePackages = activeEntitlements(commercialSummary);
  const activeOfficialPlanTier = activeCommercialPlanTier(activePackages, salePlans);
  const commercialState = commercialAccountState(commercial, activePackages);
  // 身份只认后端字段（enabled / allowed）。商品是否带 model_credit_units 不能
  // 决定一个人是不是 credit 账户：存量老用户卖的就是旧额度商品，按商品推断会
  // 把他们的旧额度藏起来。所以所有账号都读一次 credit 接口，再决定显示哪套额度。
  const activeCreditPlans = activePackages.map(item => ({ ...item, creditUnits: Number(item.model_credit_units || item.plan_model_credit_units || [...(commercialSummary?.plans || []), ...catalogPlans].find(plan => entitlementMatchesPlan(item, plan))?.model_credit_units || 0) }));
  const creditState = useModelCreditAccount(usageRevision);
  const creditIdentity = modelCreditIdentity(creditState.account);
  const creditAllowance = Math.max(0, ...activeCreditPlans.map(item => item.creditUnits));
  // blocked（enabled=true, allowed=false）仍然是 credit 账户：余额照常显示，只是
  // 「当期可用」为否。allowed=false 不能当成到期结论，也可能是权限被收回。
  const hasCreditAccount = creditIdentity.enabled;
  const creditNotice = creditState.error
    ? creditState.error
    : (creditIdentity.known && !creditIdentity.enabled ? MODEL_CREDIT_LEGACY_NOTICE : '');
  const currentResetInfo = hasCreditAccount
    ? { cycle: true, detail: MODEL_CREDIT_CYCLE_NOTE }
    : usageResetInfo(currentUsage);
  const currentResetText = currentResetInfo.cycle
    ? currentResetInfo.detail
    : `下次重置时间：${String(currentResetInfo.detail || '').replace(/^下次\s*/, '')}`;
  const currentQuota = hasCreditAccount
    ? modelCreditQuotaDisplay(creditState.account, creditAllowance, creditIdentity)
    : currentQuotaDisplay(currentUsage, commercialEnabled);
  const quotaUsedValue = /^已用 (\d+(?:\.\d+)?)(%\+?)$/.exec(currentQuota.meta);
  const checkoutCountdown = commercialOrderCountdown(checkoutOrder, checkoutClock);
  const openOrders = commercialOrders.filter(order => ['created', 'pending', 'paid'].includes(order.status));
  const fulfilledOrders = commercialOrders.filter(order => order.status === 'fulfilled');
  const closedOrders = commercialOrders.filter(order => (
    ['closed', 'failed', 'refunding', 'refunded', 'cancelled'].includes(order.status)
  ));
  const orderFilters = [
    { id: 'all', label: '全部', count: commercialOrders.length },
    { id: 'open', label: '待处理', count: openOrders.length },
    { id: 'fulfilled', label: '已生效', count: fulfilledOrders.length },
    { id: 'closed', label: '退款 / 关闭', count: closedOrders.length },
  ];
  const availableOrderFilters = orderFilters.filter((filter) => (
    filter.id === 'all' || filter.count > 0 || filter.id === orderFilter
  ));
  const filteredOrders = commercialOrders.filter((order) => {
    if (orderFilter === 'open') return ['created', 'pending', 'paid'].includes(order.status);
    if (orderFilter === 'fulfilled') return order.status === 'fulfilled';
    if (orderFilter === 'closed') {
      return ['closed', 'failed', 'refunding', 'refunded', 'cancelled'].includes(order.status);
    }
    return true;
  });
  const visibleOrders = showAllOrders ? filteredOrders : filteredOrders.slice(0, 8);
  const purchaseIsUpgrade = Boolean(
    purchasePlan && activeOfficialPlanTier > 0 && commercialPlanTier(purchasePlan) > activeOfficialPlanTier,
  );
  const purchaseIsRenewal = Boolean(
    purchasePlan && activeOfficialPlanTier > 0 && commercialPlanTier(purchasePlan) === activeOfficialPlanTier,
  );
  const purchaseIsIncluded = Boolean(purchasePlan && commercialPlanTier(purchasePlan) > 0
    && commercialPlanTier(purchasePlan) < activeOfficialPlanTier);
  // The checkout summary used to promise a cloud worker for any of three
  // hard-coded slugs. The server decides that per plan (`cloud_worker_included`)
  // and strips it from the public catalogue, so the buyer-facing copy cannot
  // read it. Keep the promise only for a plan on the ladder: a package that
  // bought a server before always sat on a rung, and inventing a claim for a
  // package that does not mint one over-promises in the other direction.
  const purchaseIncludesCloudWorker = Boolean(
    purchasePlan && commercialPlanTier(purchasePlan) > 0,
  );

  useEffect(() => {
    let cancelled = false;
    api.getRelayUsage({ scope: 'total' })
      .then((data) => {
        if (!cancelled) setCurrentUsage(data?.summary || null);
      })
      .catch(() => {
        if (!cancelled) setCurrentUsage(null);
      });
    return () => {
      cancelled = true;
    };
  }, [relayKey?.prefix, usageRevision, JSON.stringify(commercial?.summary?.entitlements || [])]);

  const redeemInvite = async () => {
    const code = inviteCode.trim();
    if (!code) {
      setError('请输入邀请码。');
      return;
    }
    setInviteLoading(true);
    setError('');
    try {
      const previousEntitlementIDs = new Set(
        (commercial?.summary?.entitlements || []).map((item) => String(item?.id || '')).filter(Boolean),
      );
      const data = await api.redeemRelayInvite(code);
      setCommercial({ ...(commercial || {}), enabled: true, summary: data.summary, note: data.note || commercial?.note });
      setUsageRevision((current) => current + 1);
      setInviteCode('');
      setCopied('invite');
      const inviteEntitlements = (data?.summary?.entitlements || []).filter((item) => item?.source === 'invite');
      const redeemed = inviteEntitlements.find((item) => item?.id && !previousEntitlementIDs.has(String(item.id)))
        || [...inviteEntitlements].sort((left, right) => (
          new Date(right?.starts_at || 0).getTime() - new Date(left?.starts_at || 0).getTime()
        ))[0];
      feedback.notify({
        tone: 'success',
        message: `${redeemed?.plan_name || '套餐'}已通过邀请码生效`,
      });
      window.setTimeout(() => setCopied(''), 1400);
    } catch (err) {
      setError(err.message || '邀请码兑换失败');
    } finally {
      setInviteLoading(false);
    }
  };

  const refreshCommercialState = async (options = {}) => {
    const [commercialResult, catalogResult, ordersResult] = await Promise.allSettled([
      api.getRelayCommercial(options),
      api.getCommercialCatalog(options),
      api.getCommercialOrders('', options),
    ]);
    if (commercialResult.status === 'fulfilled') setCommercial(commercialResult.value);
    if (catalogResult.status === 'fulfilled') {
      const catalogData = catalogResult.value;
      setCommercialCatalog(catalogData);
      const channels = Array.isArray(catalogData?.channels) ? catalogData.channels : [];
      setPaymentChannel((current) => channels.some((channel) => channel.id === current) ? current : (channels[0]?.id || ''));
    }
    if (ordersResult.status === 'fulfilled' && Array.isArray(ordersResult.value?.orders)) {
      const orders = ordersResult.value.orders;
      setOrdersState('ready');
      setCommercialOrders(orders);
      reconcileCommercialPaymentRequestIDs(paymentRequestIDs.current, orders);
    } else if (!options.signal?.aborted) {
      setOrdersState('failed');
    }
    if (commercialResult.status === 'fulfilled') {
      setUsageRevision((current) => current + 1);
    }
    const failed = [commercialResult, catalogResult, ordersResult].find((result) => result.status === 'rejected');
    if (failed) throw failed.reason;
  };

  const createCommercialOrder = async (plan, paymentWindow = null) => {
    if (plan.catalogUnavailable || (commercialPlanTier(plan) > 0 && commercialPlanTier(plan) < activeOfficialPlanTier)) return;
    if (!paymentChannel) {
      setError('支付通道尚未配置。');
      return;
    }
    const existing = commercialOrders.find((order) => (
      ['created', 'pending'].includes(order.status) && order.channel === paymentChannel
      && (plan.kind === 'credit_topup' ? order.kind === 'credit_topup' && order.amount_fen === plan.amount_fen : order.plan_id === plan.id)
    ));
    if (existing) {
      setCheckoutInOrderHistory(false);
      setPaymentPollError('');
      setCheckoutOrder(existing);
      setError('');
      if (paymentWindow && existing.checkout_url) paymentWindow.location.replace(existing.checkout_url);
      else if (paymentWindow) paymentWindow.close();
      return existing;
    }
    setPaymentLoading(`create:${plan.id}`);
    setError('');
    setWarning('');
    const requestKey = `${plan.id}:${paymentChannel}`;
    const clientRequestID = paymentRequestIDs.current.get(requestKey) || newCommercialClientRequestID();
    paymentRequestIDs.current.set(requestKey, clientRequestID);
    saveCommercialPaymentRequestIDs(paymentRequestIDs.current);
    try {
      const data = plan.kind === 'credit_topup'
        ? await api.createCreditTopupOrder(plan.amount_fen, clientRequestID, { timeoutMs: 40_000 })
        : await api.createCommercialOrder(plan.id, paymentChannel, clientRequestID, { timeoutMs: 40_000 });
      if (data.order && !['created', 'pending'].includes(data.order.status)) {
        paymentRequestIDs.current.delete(requestKey);
        saveCommercialPaymentRequestIDs(paymentRequestIDs.current);
      }
      setPaymentPollError('');
      setCheckoutInOrderHistory(false);
      setCheckoutOrder(data.order || null);
      setCommercialOrders((current) => {
        const next = (current || []).filter((item) => item.order_no !== data.order?.order_no);
        return data.order ? [data.order, ...next] : next;
      });
      if (paymentWindow && data.order?.checkout_url) {
        paymentWindow.location.replace(data.order.checkout_url);
      } else if (paymentWindow) {
        paymentWindow.close();
      }
      return data.order || null;
    } catch (err) {
      if (paymentWindow) paymentWindow.close();
      if (Number(err.status) >= 400 && Number(err.status) < 500 && Number(err.status) !== 408) {
        paymentRequestIDs.current.delete(requestKey);
        saveCommercialPaymentRequestIDs(paymentRequestIDs.current);
      }
      if (['NETWORK_ERROR', 'REQUEST_TIMEOUT'].includes(err.code) || Number(err.status) >= 500) {
        setError('暂时无法确认订单是否创建成功。请勿重复发起新订单；再次确认相同商品会继续恢复原订单。');
      } else {
        setError(err.message || '创建订单失败');
      }
      return null;
    } finally {
      setPaymentLoading('');
    }
  };

  const confirmCommercialPurchase = async () => {
    if (ordersState === 'loading' || !purchasePlan || purchasePlan.catalogUnavailable || purchaseIsIncluded || !paymentChannel || purchaseSubmittingRef.current) return;
    purchaseSubmittingRef.current = true;
    let paymentWindow = null;
    let popupBlocked = false;
    if (paymentChannel === 'alipay_page') {
      paymentWindow = openWithoutSavedAccounts('about:blank');
      if (paymentWindow) {
        try {
          paymentWindow.document.title = '正在打开支付宝';
          paymentWindow.document.body.textContent = '正在创建订单并打开支付宝官方收银台…';
        } catch {
          // The checkout still opens even when the placeholder document cannot be styled.
        }
      } else {
        popupBlocked = true;
      }
    }
    try {
      const order = await createCommercialOrder(purchasePlan, paymentWindow);
      if (order) {
        setPurchasePlan(null);
        if (popupBlocked) setWarning('浏览器拦截了新窗口。请点击“前往支付宝付款”继续。');
      }
    } finally {
      purchaseSubmittingRef.current = false;
    }
  };

  const openCommercialOrder = (order) => {
    setPurchasePlan(null);
    setCheckoutInOrderHistory(false);
    setPaymentPollError('');
    setCheckoutOrder(order);
    if (order?.checkout_url) {
      const opened = openWithoutSavedAccounts(order.checkout_url);
      if (!opened) setWarning('浏览器拦截了支付宝窗口，请在订单详情中点击付款按钮。');
    }
  };

  const selectCommercialPlan = (plan) => {
    purchaseFromChooserRef.current = true;
    setPlanChooserOpen(false);
    setCheckoutOrder(null);
    setCheckoutInOrderHistory(false);
    setPurchasePlan(plan);
  };

  const returnFromPurchase = () => {
    setPurchasePlan(null);
    if (purchaseFromChooserRef.current) setPlanChooserOpen(true);
    purchaseFromChooserRef.current = false;
  };

  const openCommercialOrderFromChooser = (order) => {
    setPlanChooserOpen(false);
    openCommercialOrder(order);
  };

  useEffect(() => {
    if (!planChooserOpen) return undefined;
    chooserOpenerRef.current = modalRef.current?.querySelector('[aria-controls="relay-access-plan-chooser"]');
    chooserCloseRef.current?.focus();
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setPlanChooserOpen(false);
      }
      if (event.key !== 'Tab') return;
      const focusable = [...planChooserRef.current.querySelectorAll('button:not([disabled]):not([tabindex="-1"]), a[href], [tabindex="0"]')];
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      const opener = chooserOpenerRef.current;
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [planChooserOpen]);

  const cancelCommercialOrder = async () => {
    if (!checkoutOrder?.order_no || !['created', 'pending', 'failed'].includes(checkoutOrder.status)) return;
    const confirmed = await feedback.confirm({
      title: '取消这笔订单？',
      message: '未支付订单将被关闭。如果付款刚刚完成，系统仍会以支付宝结果为准并发放对应权益或点数。',
      confirmLabel: '取消订单',
      tone: 'danger',
    });
    if (!confirmed) return;
    setPaymentLoading(`cancel:${checkoutOrder.order_no}`);
    setError('');
    setWarning('');
    try {
      const data = await api.cancelCommercialOrder(checkoutOrder.order_no, { timeoutMs: 25_000 });
      if (!data?.order) throw new Error('暂未读取到取消结果');
      setCheckoutOrder(data.order);
      setCommercialOrders((current) => updateCommercialOrder(current, data.order));
      clearCommercialPaymentRequestIDForOrder(paymentRequestIDs.current, data.order);
      feedback.notify({ tone: 'success', message: '订单已取消' });
    } catch (err) {
      setError(err.message || '取消订单失败，请刷新状态后重试。');
      try {
        const data = await api.getCommercialOrders(checkoutOrder.order_no, { timeoutMs: 20_000 });
        if (data?.order) setCheckoutOrder(data.order);
      } catch {
        // Preserve the original cancellation error.
      }
    } finally {
      setPaymentLoading('');
    }
  };

  useEffect(() => {
    setCheckoutClock(Date.now());
    const timer = window.setInterval(() => setCheckoutClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (purchasePlan) {
      purchaseConfirmRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
      purchaseConfirmRef.current?.querySelector('button')?.focus();
    }
  }, [purchasePlan?.id]);

  useEffect(() => {
    if (checkoutOrder) checkoutRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  }, [checkoutOrder?.order_no]);

  const confirmCommercialTestPayment = async () => {
    if (!checkoutOrder?.order_no) return;
    setPaymentLoading(`confirm:${checkoutOrder.order_no}`);
    setError('');
    setWarning('');
    try {
      const data = await api.confirmCommercialTestPayment(checkoutOrder.order_no);
      setCheckoutOrder(data.order || checkoutOrder);
      try {
        await refreshCommercialState();
      } catch {
        setWarning('测试支付已完成，但页面状态暂未全部刷新，请稍后重试。');
      }
    } catch (err) {
      setError(err.message || '测试支付失败');
    } finally {
      setPaymentLoading('');
    }
  };

  const refreshCheckoutOrder = async () => {
    if (!checkoutOrder?.order_no) return;
    setPaymentLoading(`refresh:${checkoutOrder.order_no}`);
    setPaymentPollError('');
    setError('');
    try {
      const data = await api.getCommercialOrders(checkoutOrder.order_no, { timeoutMs: 20_000 });
      if (!data?.order) throw new Error('暂未读取到订单状态');
      setCheckoutOrder(data.order);
      setCommercialOrders((current) => updateCommercialOrder(current, data.order));
      if (!['created', 'pending'].includes(data.order.status)) {
        clearCommercialPaymentRequestIDForOrder(paymentRequestIDs.current, data.order);
      }
      if (data.order.status === 'fulfilled') {
        await refreshCommercialState({ timeoutMs: 20_000 });
      }
    } catch (err) {
      setPaymentPollError(err.message || '订单状态刷新失败，请稍后重试。');
    } finally {
      setPaymentLoading('');
    }
  };

  const claimCommercialTrial = async () => {
    setTrialLoading(true);
    setError('');
    setWarning('');
    try {
      const data = await api.claimCommercialTrial();
      setCommercial({ ...(commercial || {}), enabled: true, summary: data.summary });
      try {
        await refreshCommercialState();
      } catch {
        setWarning('体验包已领取，但页面状态暂未全部刷新，请稍后重试。');
      }
    } catch (err) {
      setError(err.message || '体验包领取失败');
    } finally {
      setTrialLoading(false);
    }
  };

  useEffect(() => {
    if (!checkoutOrder?.order_no || !['created', 'pending', 'paid', 'closed'].includes(checkoutOrder.status)) return undefined;
    let cancelled = false;
    let timer = null;
    let failures = 0;
    let paidAttempts = 0;
    let shouldContinue = true;
    let closedAttemptsRemaining = checkoutOrder.status === 'closed' ? 3 : 0;
    let nextDelayMs = checkoutOrder.status === 'closed' ? 11_000 : 2500;
    const controller = new AbortController();
    const poll = async () => {
      try {
        const data = await api.getCommercialOrders(checkoutOrder.order_no, {
          signal: controller.signal,
          timeoutMs: 20_000,
        });
        if (cancelled || !data?.order) return;
        failures = 0;
        setPaymentPollError('');
        setCheckoutOrder(data.order);
        setCommercialOrders((current) => updateCommercialOrder(current, data.order));
        if (data.order.status === 'closed') {
          closedAttemptsRemaining -= 1;
          shouldContinue = closedAttemptsRemaining > 0;
          nextDelayMs = 11_000;
        } else {
          shouldContinue = ['created', 'pending', 'paid'].includes(data.order.status);
          nextDelayMs = 2500;
        }
        if (!shouldContinue) {
          clearCommercialPaymentRequestIDForOrder(paymentRequestIDs.current, data.order);
        }
      } catch (err) {
        if (cancelled || err.code === 'REQUEST_ABORTED') return;
        failures += 1;
        if (checkoutOrder.status === 'closed') {
          closedAttemptsRemaining -= 1;
          shouldContinue = closedAttemptsRemaining > 0;
          nextDelayMs = 11_000;
        }
        if (failures >= 2) {
          setPaymentPollError('支付状态暂时未更新，订单已保留，正在继续查询。');
        }
      } finally {
        if (!cancelled && shouldContinue && checkoutOrder.status === 'paid' && ++paidAttempts >= 24) {
          setPaymentPollError('支付已确认。到账可能需要几分钟，请稍后刷新状态。');
        } else if (!cancelled && shouldContinue) timer = window.setTimeout(poll, nextDelayMs);
      }
    };
    poll();
    return () => {
      cancelled = true;
      controller.abort();
      if (timer) window.clearTimeout(timer);
    };
  }, [checkoutOrder?.order_no, checkoutOrder?.status]);

  useEffect(() => {
    if (!checkoutOrder?.order_no || checkoutOrder.status !== 'fulfilled') return undefined;
    let cancelled = false;
    let timer = null;
    let attempts = 0;
    const controller = new AbortController();
    const refresh = async () => {
      attempts += 1;
      try {
        await refreshCommercialState({ signal: controller.signal, timeoutMs: 20_000 });
        if (!cancelled) {
          setPaymentPollError('');
          setWarning('');
        }
      } catch (err) {
        if (cancelled || err.code === 'REQUEST_ABORTED') return;
        if (attempts < 3) {
          timer = window.setTimeout(refresh, 5000);
        } else {
          setPaymentPollError('支付已经确认，但额度状态暂未刷新。订单已保留，请稍后重新打开查看。');
        }
      }
    };
    refresh();
    return () => {
      cancelled = true;
      controller.abort();
      if (timer) window.clearTimeout(timer);
    };
  }, [checkoutOrder?.order_no, checkoutOrder?.status]);

  const handleModalKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      if (purchasePlan) returnFromPurchase();
      else if (checkoutOrder) setCheckoutOrder(null);
      else onClose();
      return;
    }
    if (event.key !== 'Tab' || !modalRef.current) return;
    const focusable = [...modalRef.current.querySelectorAll(
      'button:not([disabled]), input:not([disabled]), a[href], summary, [tabindex]:not([tabindex="-1"])',
    )].filter((element) => {
      if (element.getAttribute('aria-hidden') === 'true') return false;
      const closedDisclosure = element.closest('details:not([open])');
      return !closedDisclosure || element === closedDisclosure.querySelector('summary');
    });
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement?.id === 'relay-access-dialog-title')) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const checkoutPaymentContent = checkoutOrder && (
    <>
      {checkoutOrder.status === 'pending' && checkoutOrder.checkout_url && (
        <div className="relay-access-payment-redirect">
          <div>
            {!checkoutInOrderHistory && <strong>{checkoutPaymentLabel} {formatPriceFen(checkoutOrder.amount_fen)}</strong>}
            <span>将在支付宝官方收银台完成付款；支付成功后此处会自动更新。</span>
          </div>
          <a
            href={checkoutOrder.checkout_url}
            target="_blank"
            rel="noopener noreferrer"
          >
            前往支付宝付款
            <ExternalLink size={15} />
          </a>
        </div>
      )}
      {checkoutOrder.status === 'pending' && checkoutOrder.channel !== 'test' && !checkoutOrder.checkout_url && (
        <div className="relay-access-period-note">正在恢复支付宝收银台链接，请稍候。</div>
      )}
      {checkoutOrder.status === 'created' && (
        <div className="relay-access-period-note">订单已保存，正在恢复支付链接。</div>
      )}
      {checkoutOrder.status === 'pending' && checkoutOrder.channel === 'test' && commercialCatalog?.test_mode && (
        <button
          type="button"
          className="relay-access-test-payment"
          onClick={() => confirmCommercialTestPayment()}
          disabled={Boolean(paymentLoading)}
        >
          {paymentLoading === `confirm:${checkoutOrder.order_no}` ? '入账中…' : '完成灰度测试支付'}
        </button>
      )}
      {checkoutOrder.status === 'paid' && (
        <div className="relay-access-payment-success pending"><RotateCcw size={16} />{checkoutOrder.kind === 'credit_topup' ? '支付已确认，充值点数正在到账。' : '支付已确认，正在发放套餐权益。'}</div>
      )}
      {checkoutOrder.status === 'fulfilled' && !checkoutInOrderHistory && (
        <div className="relay-access-payment-success"><BadgeCheck size={16} />{checkoutOrder.kind === 'credit_topup'
          ? '支付成功，充值点数已入账。如有欠款会先抵扣欠款。'
          : '支付成功，套餐已生效。用量数据可能延迟几分钟刷新。'}</div>
      )}
      {paymentPollError && <InlineFeedback tone="warning">{paymentPollError}</InlineFeedback>}
      <div className="relay-access-checkout-actions">
        {!checkoutInOrderHistory && <span>{commercialOrderEventLabel(checkoutOrder)} · {formatShortDateTime(commercialOrderEventTime(checkoutOrder))}</span>}
        <div>
          {['created', 'pending', 'failed'].includes(checkoutOrder.status) && (
            <button type="button" className="danger" onClick={() => cancelCommercialOrder()} disabled={Boolean(paymentLoading)}>
              <X size={14} />
              {paymentLoading === `cancel:${checkoutOrder.order_no}` ? '取消中…' : '取消订单'}
            </button>
          )}
          <button type="button" onClick={() => refreshCheckoutOrder()} disabled={Boolean(paymentLoading)}>
            <RotateCcw size={14} />
            {paymentLoading === `refresh:${checkoutOrder.order_no}` ? '刷新中…' : '刷新状态'}
          </button>
        </div>
      </div>
    </>
  );

  const redemption = commercialEnabled ? (
    <details className="relay-access-redeem-disclosure">
      <summary>
        <span>
          <strong>兑换邀请码</strong>
          <em>已有邀请码时使用</em>
        </span>
        <span>填写</span>
      </summary>
      <div className="relay-access-invite-section">
        <span id="relay-access-invite-help">兑换成功后，套餐权益会直接加入当前账号。</span>
        <form
          className="relay-access-invite-form"
          onSubmit={(event) => {
            event.preventDefault();
            redeemInvite();
          }}
        >
          <label className="oc-visually-hidden" htmlFor="relay-access-invite-code">邀请码</label>
          <input
            id="relay-access-invite-code"
            name="invite_code"
            value={inviteCode}
            onChange={(event) => setInviteCode(event.target.value)}
            placeholder="输入邀请码…"
            autoComplete="off"
            spellCheck={false}
            aria-describedby="relay-access-invite-help"
            disabled={inviteLoading}
          />
          <button type="submit" disabled={inviteLoading}>
            {inviteLoading ? '兑换中…' : copied === 'invite' ? '已兑换' : '兑换'}
          </button>
        </form>
      </div>
    </details>
  ) : commercial ? (
    <div className="relay-access-token-note">
      <Gift size={16} />
      <span>{commercial?.note || '套餐和邀请码仍在内部测试。当前额度、API Key 和模型调用不受影响。'}</span>
    </div>
  ) : <InlineFeedback tone="error">套餐权益读取失败，请关闭后重试。</InlineFeedback>;

  return (
    <div className="oc-modal-overlay" onClick={onClose}>
      <div
        ref={modalRef}
        data-q-account={tide ? commercialView : undefined}
        className="oc-modal relay-access-modal relay-access-account cc-settings-secondary-surface"
        role="dialog"
        aria-modal="true"
        aria-labelledby="relay-access-dialog-title"
        aria-describedby="relay-access-dialog-description"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={handleModalKeyDown}
      >
        <div className="oc-modal-header relay-access-header cc-settings-secondary-header">
          <div className="cc-settings-secondary-header-copy">
            <h3 id="relay-access-dialog-title" tabIndex={-1} className="cc-dialog-reading-focus">{tide ? '账户中心' : '套餐与权益'}</h3>
            <p id="relay-access-dialog-description">{tide ? '管理套餐、订单、开发者凭证与好友邀请。' : '查看当前用量、套餐权益与订单记录。'}</p>
          </div>
          <button ref={closeButtonRef} type="button" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <div className="relay-access-body" data-loading-region="" aria-busy={loading}>
          {loading && (
            <LoadingState kind="files" className="relay-access-account-loading" label="正在读取套餐与权益" />
          )}
          {error && <InlineFeedback tone="error">{error}</InlineFeedback>}
          {warning && <InlineFeedback tone="warning">{warning}</InlineFeedback>}

          <section className="relay-access-commerce">
            {!loading && <>
            <div className="relay-access-section-head">
              <div>
                <div className="relay-access-title">套餐概览</div>
                <div className="oc-settings-secondary">
                  {activePackages.length > 0
                    ? summarizeCommercial(commercialSummary)
                    : commercialEnabled
                      ? '当前没有有效套餐'
                    : commercial ? '套餐兑换暂未开放；当前额度和 API Key 不受影响。' : '套餐权益暂时无法读取，请关闭后重试。'}
                </div>
              </div>
              <span className={`relay-access-state ${commercialState.className}`}>
                {commercialState.label}
              </span>
            </div>

            {tide && <TidePass visuals={visuals} title={currentQuota.title} value={currentQuota.meta} caption={currentQuota.detail} details={[currentQuota.meta, currentQuota.buckets || currentQuota.note || currentQuota.detail, currentQuota.frozenNote, currentQuota.period]}/>}
            {tide && <nav className="q-accounts" aria-label="账户功能">
              {[
                ['plans',CreditCard,'额度与权益','套餐与充值'],
                ['orders',ReceiptText,'订单记录',commercialOrders.length ? commercialOrders.length + ' 笔订单' : '购买与续费'],
                ['developer',KeyRound,'开发者','API Key 与接入'],
                ['invite',Gift,'邀请好友','邀请与兑换'],
              ].map(([id,Icon,label,caption]) => <button type="button" key={id} data-id={id}
                aria-pressed={commercialView === id} onClick={() => setCommercialView(id)}>
                <Icon size={19} strokeWidth={1.65}/><span>{label}<small>{caption}</small></span>
              </button>)}
            </nav>}
            <div className={`relay-access-current-quota ${currentQuota.className}`}>
              <div className="relay-access-current-quota-head">
                {tide ? <div className="q-plan-status">
                  <small>当前套餐</small>
                  <strong>{activePackages.length ? activePackages.map(item=>item.plan_name || item.plan_slug).filter(Boolean).join(' · ') || commercialState.label : commercialState.label}</strong>
                </div> : <div className="relay-access-current-quota-heading">
                  <span>{currentQuota.title}{quotaUsedValue ? ' · 已用' : ''}</span>
                  <div className="relay-access-current-quota-reading">
                    <strong>
                      {quotaUsedValue ? <>
                        <span className="oc-visually-hidden">已用 </span>
                        {quotaUsedValue[1]}<small>{quotaUsedValue[2]}</small>
                      </> : currentQuota.meta}
                    </strong>
                    <em>{currentQuota.detail}</em>
                  </div>
                </div>}
                <div className="relay-access-current-quota-actions">
                  {salePlans.length > 0 && (
                    <button
                      type="button"
                      className="relay-access-upgrade-button"
                      aria-haspopup="dialog"
                      aria-expanded={planChooserOpen}
                      aria-controls="relay-access-plan-chooser"
                      onClick={() => {
                        setPlanChooserAudience('personal');
                        setPlanChooserOpen(true);
                      }}
                    >
                      升级套餐
                    </button>
                  )}
                  <button
                    type="button"
                    className="oc-btn oc-btn-default"
                    aria-haspopup="dialog"
                    onClick={() => {
                      onClose();
                      window.dispatchEvent(new CustomEvent('cc:open-cloud-worker-manager', { detail: { showAll: true } }));
                    }}
                  >
                    {tide ? '升级云端设备' : '机器配置升配'}
                  </button>
                </div>
              </div>
              <div
                className="relay-access-quota-bar" hidden={tide && !quotaUsedValue && !hasCreditAccount}
                role="progressbar"
                aria-label="套餐总用量"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.min(100, Math.max(0, currentQuota.percent))}
                aria-valuetext={currentQuota.meta}
              >
                <i style={{ width: `${Math.min(100, Math.max(0, currentQuota.percent))}%` }} />
              </div>
              <div className="relay-access-current-quota-cycle">
                {!hasCreditAccount && <span className="relay-access-current-quota-note">{currentQuota.note}</span>}
                <span>{currentResetText}</span>
              </div>
              {hasCreditAccount && currentQuota.buckets && (
                <div className="relay-access-current-quota-cycle">
                  <span className="relay-access-current-quota-note">{currentQuota.buckets}</span>
                </div>
              )}
              {/* 冻结额度只有后端给出正数时才出现；它是续费后能解锁的余额，不是当前可消费额度。 */}
              {hasCreditAccount && currentQuota.frozenNote && (
                <div className="relay-access-current-quota-cycle">
                  <span className="relay-access-current-quota-note">{currentQuota.frozenNote}</span>
                </div>
              )}
              {hasCreditAccount && currentQuota.status && (
                <div className="relay-access-current-quota-cycle">
                  <span className="relay-access-current-quota-note">{currentQuota.status}</span>
                </div>
              )}
              {/* 周期行只用后端给的 monthly_period_starts_at/ends_at、subscription_expires_at、
                  next_refresh_at：没有月周期的账号（legacy / 邀请码）这里为空，不编日期，也不推算月份。 */}
              {hasCreditAccount && currentQuota.period && (
                <div className="relay-access-current-quota-cycle">
                  <span className="relay-access-current-quota-note">{currentQuota.period}</span>
                </div>
              )}
              {creditNotice && (
                <div className="relay-access-current-quota-cycle">
                  <span className="relay-access-current-quota-note">{creditNotice}</span>
                </div>
              )}
            </div>

            </>}
            <div className="relay-access-billing-toolbar">
              {!tide && <SlidingSegments value={commercialView}
                className="relay-access-billing-tabs"
                role="tablist"
                aria-label="套餐信息"
                onKeyDown={handleTabListKeyDown}
              >
                <button
                  id="relay-access-entitlements-tab"
                  type="button"
                  role="tab"
                  aria-selected={commercialView === 'plans'}
                  aria-controls="relay-access-entitlements-panel"
                  tabIndex={commercialView === 'plans' ? 0 : -1}
                  className={commercialView === 'plans' ? 'active' : ''}
                  onClick={() => setCommercialView('plans')}
                >
                  <BadgeCheck size={15} />
                  当前权益
                </button>
                <button
                  id="relay-access-orders-tab"
                  type="button"
                  role="tab"
                  aria-selected={commercialView === 'orders'}
                  aria-controls="relay-access-orders-panel"
                  tabIndex={commercialView === 'orders' ? 0 : -1}
                  className={commercialView === 'orders' ? 'active' : ''}
                  onClick={() => setCommercialView('orders')}
                >
                  <History size={15} />
                  订单记录
                  {commercialOrders.length > 0 && <span>{commercialOrders.length}</span>}
                </button>
              </SlidingSegments>}
              {commercialView === 'orders' && commercialOrders.length > 0 && availableOrderFilters.length > 1 && (
                <SlidingSegments value={orderFilter} className="relay-access-order-filters" role="group" aria-label="筛选订单">
                  {availableOrderFilters.map((filter) => (
                    <button
                      type="button"
                      key={filter.id}
                      className={orderFilter === filter.id ? 'active' : ''}
                      aria-pressed={orderFilter === filter.id}
                      onClick={() => {
                        setOrderFilter(filter.id);
                        setShowAllOrders(false);
                      }}
                    >
                      {filter.label}
                    </button>
                  ))}
                </SlidingSegments>
              )}
            </div>

            {purchasePlan && (
              <div ref={purchaseConfirmRef} className="relay-access-purchase-confirm" role="dialog" aria-label={purchasePlan.kind === 'credit_topup' ? '确认充值点数' : '确认购买套餐'}>
                <div>
                  <span>{purchaseIsRenewal ? '确认续费' : '确认购买'}</span>
                  <strong>{purchasePlan.name}</strong>
                  <p>{purchasePlan.kind === 'credit_topup'
                    ? `${formatPriceFen(purchasePlan.amount_fen)}，支付确认后计入付费余额；如有欠款先抵扣欠款。充值不附带机器，不改变套餐周期，可用于模型消耗和机器升配。`
                    : purchasePlan.catalogUnavailable && !purchasePlan.useCatalogPresentation && planPresentationOverrides[purchasePlan.slug]?.purchaseDescription
                    ? planPresentationOverrides[purchasePlan.slug].purchaseDescription
                    : Number(purchasePlan.model_credit_units || purchasePlan.monthlyCredits) > 0
                    ? `${formatPriceFen(purchasePlan.price_fen)} / 月，每周期 ${formatModelCreditPoints(purchasePlan.model_credit_units || purchasePlan.monthlyCredits * 1_000_000)} credit，按订阅生效日逐自然月计算；${purchaseIsRenewal ? '提前续费只延长有效期，下一期开始时发放额度' : '本期月额度在套餐生效后发放'}。有效期内未用月额度结转到下一期；到期后未用部分冻结、续费后解锁，到期期间不发新额度，不自动续费。`
                    : purchaseIsRenewal
                    ? `${formatPriceFen(purchasePlan.price_fen)}，续费后从当前套餐到期日顺延 ${Number(purchasePlan.duration_days || 30)} 天；不会自动扣款。云托管员工是否恢复取决于它自己的状态：仍在数据保留期内的到期暂停机器，续费后可以恢复运行；已释放或已删除的实例无法恢复；人工暂停的机器不会因续费自动恢复，需要联系管理员处理。`
                    : purchaseIsUpgrade
                    ? `${formatPriceFen(purchasePlan.price_fen)}，支付成功后立即切换，旧套餐剩余时间不顺延；新套餐从支付时刻重新计算 ${Number(purchasePlan.duration_days || 30)} 天，额度按新套餐重置。`
                    : `${formatPriceFen(purchasePlan.price_fen)}，每期 ${Number(purchasePlan.duration_days || 30)} 天，不自动续费。${purchaseIncludesCloudWorker ? '已创建的云托管员工以单台机器自己的到期与数据保留截止为准：普通机器到期后通常保留 7 天，期间续费可恢复；存量机器的保留承诺保持不变。' : ''}`}</p>
                  {ordersState === 'loading' && <p role="status">正在核对已有订单…</p>}
                  {!paymentChannel && !purchasePlan.catalogUnavailable && <p role="status">暂无可用支付通道，请稍后重试。</p>}
                  {purchasePlan.catalogUnavailable && <p>此套餐暂未开放购买，开放后可在这里完成支付。</p>}
                </div>
                <div className="relay-access-purchase-confirm-actions">
                  <button type="button" className="secondary" onClick={returnFromPurchase} disabled={Boolean(paymentLoading)}>返回</button>
                  <button type="button" onClick={confirmCommercialPurchase} disabled={!paymentChannel || ordersState === 'loading' || Boolean(paymentLoading) || purchasePlan.catalogUnavailable || purchaseIsIncluded}>
                    <CreditCard size={15} />
                    {purchaseIsIncluded ? '已包含' : purchasePlan.catalogUnavailable ? '暂未开放购买' : paymentLoading === `create:${purchasePlan.id}` ? '正在打开…' : paymentChannel === 'alipay_page' ? '确认并前往支付宝' : '确认购买'}
                  </button>
                </div>
              </div>
            )}

            {checkoutOrder && commercialView !== 'orders' && !checkoutInOrderHistory && (
              <div ref={checkoutRef} className={`relay-access-checkout ${checkoutOrder.status}`}>
                <div className="relay-access-checkout-head">
                  <div>
                    <strong>{checkoutOrder.plan_name}</strong>
                    <span className="relay-access-checkout-order-no">
                      订单 {checkoutOrder.order_no}
                      <button
                        type="button"
                        aria-label="复制订单号"
                        title="复制订单号"
                        onClick={() => copyText(`order:${checkoutOrder.order_no}`, checkoutOrder.order_no)}
                      >
                        {copied === `order:${checkoutOrder.order_no}` ? <Check size={12} /> : <Copy size={12} />}
                      </button>
                    </span>
                  </div>
                  <div className="relay-access-checkout-head-actions">
                    <em className={commercialOrderTone(checkoutOrder.status)}>{commercialOrderStatus(checkoutOrder.status)}</em>
                    <button type="button" aria-label="关闭订单详情" title="关闭订单详情" onClick={() => setCheckoutOrder(null)}>
                      <X size={14} />
                    </button>
                  </div>
                </div>
                <div className="relay-access-checkout-meta">
                  <span><strong>{formatPriceFen(checkoutOrder.amount_fen)}</strong>订单金额</span>
                  <span><strong>{paymentChannelLabel(paymentChannels, checkoutOrder.channel)}</strong>支付方式</span>
                  <span><strong>{checkoutCountdown || formatShortDateTime(checkoutOrder.created_at) || '-'}</strong>{checkoutCountdown ? '支付剩余时间' : '创建时间'}</span>
                </div>
                {checkoutPaymentContent}
              </div>
            )}

            {!loading && commercialView === 'plans' && (
              <div
                id="relay-access-entitlements-panel"
                className="relay-access-billing-panel"
                role={tide ? "region" : "tabpanel"} aria-label={tide ? "额度与权益" : undefined}
                aria-labelledby={tide ? undefined : "relay-access-entitlements-tab"}
              >
                {commercialCatalog?.credit_topup?.enabled && !topupAvailable && <p>支付宝充值通道暂不可用。</p>}
                <CreditTopupForm tide={tide} config={commercialCatalog?.credit_topup} disabled={!topupAvailable || Boolean(paymentLoading)} onSelect={plan => {
                  setPaymentChannel('alipay_page');
                  purchaseFromChooserRef.current = false;
                  setCheckoutOrder(null);
                  setPurchasePlan(plan);
                }} />
                {!tide && commercialEnabled && activePackages.length > 0 && (
                  <div className="relay-access-entitlement-band">
                    <div className="relay-access-package-list">
                      {activePackages.map((item) => (
                        <div className="relay-access-package-row" key={`${item.id || item.plan_id}-${item.source_ref || item.starts_at}`}>
                          <span>
                            <strong>{item.plan_name || item.plan_slug || '套餐'}</strong>
                            <em>{commercialEntitlementSourceLabel(item.source)} · {item.starts_at ? `${formatShortDate(item.starts_at)} 生效` : '已生效'}</em>
                          </span>
                          <strong>{item.expires_at ? `${formatShortDate(item.expires_at)} 到期` : '长期有效'}</strong>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {!tide && commercialEnabled && activePackages.length === 0 && (
                  <div className="relay-access-token-note">
                    <Gift size={16} />
                    <span>当前没有有效套餐。你可以选购套餐或兑换套餐邀请码；特殊灰度由管理员配置。</span>
                  </div>
                )}

                {!tide && redemption}
                {commercialEnabled && !commercialEnforced && (
                  <div className="oc-settings-secondary">
                    {commercial?.note || '当前为内测账单，购买记录不会自动改变已有模型额度。'}
                  </div>
                )}
              </div>
            )}

            {commercialView === 'orders' && (
              <div
                id="relay-access-orders-panel"
                className="relay-access-billing-panel"
                role={tide ? "region" : "tabpanel"} aria-label={tide ? "订单记录" : undefined}
                aria-labelledby={tide ? undefined : "relay-access-orders-tab"}
              >
                {ordersState === 'loading' && <p role="status">正在读取订单…</p>}
                {ordersState === 'failed' && <div role="alert" className="relay-access-order-empty">
                  <strong>订单状态读取失败</strong>
                  {commercialOrders.length > 0 && <span>下方保留了上次读取的订单，状态可能有变。</span>}
                  <button type="button" onClick={() => setOrdersRevision(value => value + 1)}>重新读取订单</button>
                </div>}
                {visibleOrders.length > 0 ? (
                  <div className="relay-access-order-list">
                    {visibleOrders.map((listedOrder) => {
                      const expanded = checkoutInOrderHistory && checkoutOrder?.order_no === listedOrder.order_no;
                      const order = expanded ? checkoutOrder : listedOrder;
                      return (
                        <article className={`relay-access-order-row${expanded ? ' expanded' : ''}`} key={order.order_no}>
                          <button
                            type="button"
                            className="relay-access-order-summary"
                            aria-expanded={expanded}
                            aria-controls={`relay-access-order-${order.order_no}`}
                            onClick={() => {
                              setPaymentPollError('');
                              setCheckoutInOrderHistory(!expanded);
                              setCheckoutOrder(expanded ? null : order);
                            }}
                          >
                            <ReceiptText size={16} />
                            <span className="relay-access-order-main">
                              <span className="relay-access-order-heading">
                                <strong>{order.plan_name}</strong>
                                <em className={commercialOrderTone(order.status)}>
                                  {commercialOrderStatus(order.status)}
                                  {commercialOrderCountdown(order, checkoutClock) ? ` · ${commercialOrderCountdown(order, checkoutClock)}` : ''}
                                </em>
                              </span>
                              <span className="relay-access-order-meta">创建于 {formatShortDateTime(order.created_at)}</span>
                            </span>
                            <span className="relay-access-order-amount"><strong>{formatPriceFen(order.amount_fen)}</strong></span>
                            <ChevronDown size={15} className="relay-access-order-chevron" aria-hidden="true" />
                          </button>
                          {expanded && (
                            <div id={`relay-access-order-${order.order_no}`} ref={checkoutRef} className={`relay-access-checkout relay-access-order-details ${order.status}`}>
                              <div className="relay-access-order-detail-meta">
                                <span className="relay-access-order-id" title={order.order_no}>
                                  <span>订单号</span>
                                  <strong>{order.order_no}</strong>
                                  <button type="button" aria-label="复制订单号" title="复制订单号" onClick={() => copyText(`order:${order.order_no}`, order.order_no)}>
                                    {copied === `order:${order.order_no}` ? <Check size={12} /> : <Copy size={12} />}
                                  </button>
                                </span>
                                <span><span>支付方式</span><strong>{paymentChannelLabel(paymentChannels, order.channel)}</strong></span>
                                {!['created', 'pending'].includes(order.status) && commercialOrderEventTime(order) && (
                                  <span><span>{commercialOrderEventLabel(order)}</span><strong>{formatShortDateTime(commercialOrderEventTime(order)) || '-'}</strong></span>
                                )}
                              </div>
                              {checkoutPaymentContent}
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </div>
                ) : ordersState === 'ready' && (
                  <div className="relay-access-order-empty">
                    <strong>{commercialOrders.length > 0 ? '没有符合条件的订单' : '暂无订单记录'}</strong>
                    <span>{commercialOrders.length > 0 ? '可以切换其他状态查看。' : '购买套餐后，订单会显示在这里。'}</span>
                  </div>
                )}
                {filteredOrders.length > 8 && (
                  <button type="button" className="relay-access-order-more" onClick={() => setShowAllOrders(value => !value)}>
                    {showAllOrders ? '收起' : `查看其余 ${filteredOrders.length - 8} 条`}
                  </button>
                )}
              </div>
            )}
          </section>

          {!loading && tide && commercialView === 'invite' && <section className="q-invite">
            {redemption}
            <TideInvite visuals={visuals}/><UserReferralsPanel shareFirst/>
          </section>}
          {!loading && (!tide || commercialView === 'developer') && <>
          <div className="relay-access-developer-sections">
            <details className="relay-access-tool-disclosure relay-access-key-disclosure" open>
              <summary>
                <span>
                  <KeyRound size={17} />
                  <span>
                    <strong>我的 Key</strong>
                    <em>
                      {config.self_service_enabled
                        ? '用于第三方客户端或 CatsCo 自定义模型'
                        : '由管理员发放和管理访问凭证'}
                    </em>
                  </span>
                </span>
                <span className="relay-access-tool-disclosure-meta">
                  <span className={`relay-access-state ${stateClass}`}>{stateText}</span>
                  <span className="relay-access-tool-disclosure-label" aria-hidden="true"><ChevronDown size={16} /></span>
                </span>
              </summary>
              <section className="relay-access-key-panel relay-access-tool-disclosure-content">
                {!config.self_service_enabled && (
                  <div className="relay-access-token-note">
                    <KeyRound size={16} />
                    <span>{config.key_hint}</span>
                  </div>
                )}

                {config.self_service_enabled && keyLoading && (
                  <div className="oc-settings-secondary" role="status" aria-live="polite">正在读取你的 Key…</div>
                )}

                {keyError && <InlineFeedback tone="warning">暂时无法读取 API Key，请稍后重新打开。</InlineFeedback>}
                {config.self_service_enabled && !keyLoading && !keyError && !relayKey && (
                  <div className="relay-access-empty-key">
                    <KeyRound size={18} />
                    <div>
                      <div className="relay-access-title">还没有 API Key</div>
                      <div className="oc-settings-secondary">生成后只显示一次明文，请立刻复制到需要使用的客户端。</div>
                    </div>
                    <button type="button" className="relay-access-primary-btn" disabled={busy} onClick={createKey}>
                      {actionLoading === 'create' ? '生成中…' : '生成我的 Key'}
                    </button>
                  </div>
                )}

                {config.self_service_enabled && relayKey && (
                  <div className="relay-access-key-card">
                    <div className="relay-access-key-meta">
                      <div>
                        <span>名称</span>
                        <strong>{modelServiceKeyName(relayKey.name)}</strong>
                      </div>
                      <div>
                        <span>前缀</span>
                        <strong>{relayKey.prefix || 'sk-…'}</strong>
                      </div>
                      <div>
                        <span>更新时间</span>
                        <strong>{formatTime(relayKey.updated_at) || '-'}</strong>
                      </div>
                    </div>

                    {plainKey && (
                      <div className="relay-access-secret-box">
                        <AlertTriangle size={16} />
                        <div>
                          <div>Key 明文已显示并可复制，请只放在你信任的客户端里。</div>
                          <code>{plainKey}</code>
                        </div>
                        <button type="button" onClick={() => copyText('plain-key', plainKey)}>
                          {copied === 'plain-key' ? <Check size={15} /> : <Copy size={15} />}
                          复制 Key
                        </button>
                      </div>
                    )}

                    <div className="relay-access-key-actions">
                      <button type="button" className="relay-access-key-copy-action" disabled={busy} onClick={revealKey}>
                        <Copy size={15} />
                        {actionLoading === 'reveal' ? '显示中…' : '显示并复制'}
                      </button>
                      <button type="button" disabled={busy} onClick={rotateKey}>
                        <RotateCcw size={15} />
                        {actionLoading === 'rotate' ? '重新生成中…' : '重新生成'}
                      </button>
                      <button type="button" className="relay-access-danger-action" disabled={busy} onClick={revokeKey}>
                        <Trash2 size={15} />
                        {actionLoading === 'revoke' ? '撤销中…' : '撤销'}
                      </button>
                    </div>
                  </div>
                )}
              </section>
            </details>

            <details className="relay-access-tool-disclosure relay-access-connect-disclosure">
              <summary>
                <span>
                  <ExternalLink size={17} />
                  <span>
                    <strong>开发者接入</strong>
                    <em>接口地址与开发者控制台</em>
                  </span>
                </span>
                <span className="relay-access-tool-disclosure-label" aria-hidden="true"><ChevronDown size={16} /></span>
              </summary>
              <div className="relay-access-connect relay-access-tool-disclosure-content">
                {config.docs_url && (
                  <div className="relay-access-developer-toolbar">
                    <button
                      type="button"
                      className="relay-access-open-btn"
                      onClick={openRelayPortal}
                      disabled={actionLoading === 'portal'}
                    >
                      {actionLoading === 'portal' ? '登录中…' : '打开开发者控制台'}
                      <ExternalLink size={14} />
                    </button>
                  </div>
                )}
                <div className="relay-access-list">
                  {config.endpoints.map((endpoint) => (
                    <div className="relay-access-card" key={`${endpoint.protocol}:${endpoint.base_url}`}>
                      <div className="relay-access-card-copy">
                        <div className="relay-access-title">{protocolLabel(endpoint.protocol)}</div>
                        <div className="relay-access-url">{endpoint.base_url}</div>
                      </div>
                      <button
                        type="button"
                        className="relay-access-copy-btn"
                        aria-label={`复制 ${protocolLabel(endpoint.protocol)} 地址`}
                        title={`复制 ${protocolLabel(endpoint.protocol)} 地址`}
                        onClick={() => copyText(endpoint.protocol, endpoint.base_url)}
                      >
                        {copied === endpoint.protocol ? <Check size={16} /> : <Copy size={16} />}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </details>

            <details className="relay-access-tool-disclosure relay-access-snippet-disclosure">
              <summary>
                <span>
                  <Copy size={17} />
                  <span>
                    <strong>快速配置</strong>
                    <em>复制 OpenAI 与 Anthropic 兼容配置</em>
                  </span>
                </span>
                <span className="relay-access-tool-disclosure-label" aria-hidden="true"><ChevronDown size={16} /></span>
              </summary>
              <div className="relay-access-snippet relay-access-tool-disclosure-content">
                <div className="relay-access-snippet-code">
                  <pre>{snippet}</pre>
                  <button
                    type="button"
                    className="relay-access-snippet-copy-button"
                    onClick={() => copyText('snippet', snippet)}
                    aria-label="复制快速配置"
                  >
                    {copied === 'snippet' ? <Check size={15} /> : <Copy size={15} />}
                    复制
                  </button>
                </div>
              </div>
            </details>
          </div>
          </>}
        </div>
      </div>
      {planChooserOpen && (
        <div
          className="relay-access-plan-overlay"
          role="presentation"
          onClick={(event) => {
            event.stopPropagation();
            if (event.target === event.currentTarget) setPlanChooserOpen(false);
          }}
        >
          <section
            ref={planChooserRef}
            id="relay-access-plan-chooser"
            className="relay-access-plan-modal"
            role="dialog"
            aria-modal="true"
            aria-label="升级套餐"
            onClick={(event) => event.stopPropagation()}
          >
            <header className="relay-access-plan-modal-header">
              <div>
                <h3>选择适合你的套餐</h3>
              </div>
              <button ref={chooserCloseRef} type="button" onClick={() => setPlanChooserOpen(false)} aria-label="关闭升级套餐">
                <X size={18} />
              </button>
            </header>
            <div className="relay-access-plan-modal-body">
              <SlidingSegments value={planChooserAudience}
                className={`relay-access-plan-audience-tabs${teamPlanContent ? ' has-team' : ''}`}
                role="tablist"
                aria-label="选择方案类型"
                onKeyDown={handleTabListKeyDown}
              >
                <button
                  id="relay-access-personal-plan-tab"
                  type="button"
                  role="tab"
                  aria-selected={planChooserAudience === 'personal'}
                  aria-controls="relay-access-personal-plan-panel"
                  tabIndex={planChooserAudience === 'personal' ? 0 : -1}
                  className={planChooserAudience === 'personal' ? 'active' : ''}
                  onClick={() => setPlanChooserAudience('personal')}
                >
                  个人
                </button>
                {teamPlanContent && <button
                  id="relay-access-team-plan-tab"
                  type="button"
                  role="tab"
                  aria-selected={planChooserAudience === 'team'}
                  aria-controls="relay-access-team-plan-panel"
                  tabIndex={planChooserAudience === 'team' ? 0 : -1}
                  className={planChooserAudience === 'team' ? 'active' : ''}
                  onClick={() => setPlanChooserAudience('team')}
                >
                  团队
                </button>}
                <button
                  id="relay-access-enterprise-plan-tab"
                  type="button"
                  role="tab"
                  aria-selected={planChooserAudience === 'enterprise'}
                  aria-controls="relay-access-enterprise-plan-panel"
                  tabIndex={planChooserAudience === 'enterprise' ? 0 : -1}
                  className={planChooserAudience === 'enterprise' ? 'active' : ''}
                  onClick={() => setPlanChooserAudience('enterprise')}
                >
                  企业
                </button>
              </SlidingSegments>
              {planChooserAudience === 'personal' ? (
                <div
                  id="relay-access-personal-plan-panel"
                  role="tabpanel"
                  aria-labelledby="relay-access-personal-plan-tab"
                >
                  <CommercialPlanCards
                    showFreePlan={showFreePlan}
                    presentationOverrides={planPresentationOverrides}
                    salePlans={personalSalePlans}
                    hasCurrentCommercialPlans={hasCurrentCommercialPlans}
                    activeOfficialPlanTier={activeOfficialPlanTier}
                    activePackages={activePackages}
                    openOrders={openOrders}
                    paymentChannel={paymentChannel}
                    paymentChannels={paymentChannels}
                    paymentLoading={paymentLoading}
                    onOpenOrder={openCommercialOrderFromChooser}
                    onSelectPlan={selectCommercialPlan}
                    compact
                    className="relay-access-plan-list-chooser"
                  />
                </div>
              ) : planChooserAudience === 'team' ? (
                <div
                  id="relay-access-team-plan-panel"
                  role="tabpanel"
                  aria-labelledby="relay-access-team-plan-tab"
                >
                  {typeof teamPlanContent === 'function'
                    ? teamPlanContent({ onSelectPlan: selectCommercialPlan, catalogPlans, catalogEnabled: commercialCatalog?.enabled === true, paymentChannel })
                    : teamPlanContent}
                </div>
              ) : (
                <div
                  id="relay-access-enterprise-plan-panel"
                  role="tabpanel"
                  aria-labelledby="relay-access-enterprise-plan-tab"
                >
                  {typeof enterprisePlanContent === 'function'
                    ? enterprisePlanContent({ onSelectPlan: selectCommercialPlan, catalogPlans, catalogEnabled: commercialCatalog?.enabled === true, paymentChannel })
                    : enterprisePlanContent || <EnterprisePlanCard />}
                </div>
              )}
              {planChooserNote && <p className="relay-access-plan-chooser-note">{planChooserNote}</p>}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
