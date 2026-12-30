import { createPortal } from 'react-dom';
import { ownedTaskAgent } from '../utils/tide-model-policy';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ArrowLeft, Check, ChevronDown, ChevronRight, Loader2, Settings2 } from 'lucide-react';

import { api } from '../api';
import {
  formatModelDisplayName,
  reasoningEffortLabel,
  resolveConversationModelDisplay,
} from '../utils/relay-usage';
import {
  conversationModelFallback,
  conversationModelSwitchingAvailable,
  isConversationOverrideActive,
} from '../utils/conversation-model-state';
import CustomSelect from './custom-select';

const APPLY_POLL_MS = 2000;
const APPLY_SLOW_POLL_MS = 15000;
const APPLY_WAIT_TIMEOUT_MS = 45000;
const RUNTIME_UNAVAILABLE_REASON = '当前 CatsCo 版本暂不支持云端切换，请更新桌面端后再试';

const EMPTY_CUSTOM_MODEL = {
  protocol: 'anthropic',
  api_base: '',
  model: '',
  api_key: '',
  context_window_tokens: '',
  reasoning_effort: '',
};

const CUSTOM_PROTOCOLS = [
  { value: 'anthropic', label: 'Anthropic Messages' },
  { value: 'openai-chat-completions', label: 'OpenAI Chat Completions' },
  { value: 'openai-responses', label: 'OpenAI Responses' },
];

const CUSTOM_REASONING_EFFORTS = ['', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'disabled'];

const CUSTOM_CONTEXT_WINDOW_OPTIONS = [128000, 200000, 256000, 512000, 1000000];

function customContextWindowOptions(currentValue) {
  const current = Number(currentValue);
  if (!Number.isInteger(current) || current <= 0 || CUSTOM_CONTEXT_WINDOW_OPTIONS.includes(current)) {
    return CUSTOM_CONTEXT_WINDOW_OPTIONS;
  }
  return [current, ...CUSTOM_CONTEXT_WINDOW_OPTIONS];
}

function customDraftFromConfig(config) {
  const custom = config?.custom;
  if (!custom) return { ...EMPTY_CUSTOM_MODEL };
  return {
    protocol: custom.protocol || 'anthropic',
    api_base: custom.api_base || '',
    model: custom.model || '',
    api_key: '',
    context_window_tokens: custom.context_window_tokens ? String(custom.context_window_tokens) : '',
    reasoning_effort: custom.reasoning_effort === 'default' ? '' : custom.reasoning_effort || '',
  };
}

const CREDITS_BILLING_MODE = 'credits';

// 服务端明确标注 billing_mode=credits 时才按账户点数显示。缺 quota 从没被当成
// “额度未配置”的证据之外的任何身份信号：既不推断 credit，也不编造百分比。
function modelQuotaLabel(quota, state, billingMode) {
  if (billingMode === CREDITS_BILLING_MODE) return '使用账户点数';
  if (state === 'error') return '额度暂不可用';
  if (state !== 'loaded') return '额度同步中';
  if (!quota || quota.quota_configured !== true) return '额度未配置';
  if (quota.status === 'over_limit') return '额度已用尽';
  const remainingPercent = Number(quota.remaining_percent);
  if (!Number.isFinite(remainingPercent)) return '额度暂不可用';
  const clamped = Math.max(0, Math.min(100, remainingPercent));
  return `剩余 ${Math.round(clamped)}%`;
}

function modelQuotaTone(quota) {
  if (quota?.status === 'over_limit') return 'danger';
  if (quota?.status === 'high' || Number(quota?.percent) >= 90) return 'warning';
  return '';
}

function activeCloudSelection(config) {
  if (!config) return null;
  if (config.status === 'pending' && config.desired) return config.desired;
  if (config.status === 'failed') return config.applied || null;
  return config.applied || config.desired || null;
}

function resolveModelHeaderDisplay(config, fallbackDisplay) {
  const selection = activeCloudSelection(config);
  if (!selection || selection.kind === 'local') return fallbackDisplay;
  if (selection.kind === 'custom') {
    const model = formatModelDisplayName(config?.custom?.model) || '自定义模型';
    return {
      model,
      meta: '自备模型',
      title: `${model}；该虚拟员工使用自备模型，不消耗 CatsCo 共享额度`,
    };
  }

  const modelID = selection.model_id || '';
  const catalogModels = [...(config?.models || []), ...(config?.bot_models || [])];
  const model = formatModelDisplayName(catalogModels.find((entry) => entry.id === modelID)?.label
    || modelID || fallbackDisplay?.model) || '未知模型';
  const reasoningEffort = reasoningEffortLabel(selection.reasoning_effort);
  return {
    model,
    meta: reasoningEffort,
    title: `${model}${reasoningEffort ? `；推理强度 ${reasoningEffort}` : ''}`,
  };
}

export function formatModelContextWindowTokens(tokens) {
  const value = Number(tokens);
  if (!Number.isFinite(value) || value <= 0) return '';
  if (value >= 1_000_000) {
    const millions = value / 1_000_000;
    return `${Number.isInteger(millions) ? millions : Number(millions.toFixed(1))}M`;
  }
  if (value >= 1_000) {
    const thousands = value / 1_000;
    return `${Number.isInteger(thousands) ? thousands : Number(thousands.toFixed(1))}K`;
  }
  return String(Math.round(value));
}

export function describeModelConfigRequestError(error, action = '切换') {
  if (error?.code === 'NETWORK_ERROR') {
    if (action === '查询') return '暂时无法查询切换进度，页面会自动重试。';
    if (action === '加载') return '网络连接中断，模型列表没有加载成功。请检查网络后重试。';
    return '网络连接中断，模型没有切换。请检查网络后重试。';
  }
  const status = Number(error?.status);
  const detail = [
    error?.message,
    error?.data?.error,
    error?.data?.detail,
  ].filter(Boolean).map(String).join(' ');
  if (status === 409 && error?.data?.code === 'conversation_model_runtime_unsupported') {
    return '当前 XiaoBa 版本不支持按会话切换模型，请升级客户端后重试。';
  }
  if (status === 400 && error?.data?.code === 'conversation_model_unsupported') {
    return '会话级切换暂只支持 OpenAI Responses 模型；MiniMax、GLM 等请在下方设为员工默认。';
  }
  if (status === 400) {
    if (/api key|required|custom model|自定义/i.test(detail)) return '请完整填写自定义模型地址、模型名称和 API Key。';
    return '该模型或推理强度暂不受支持，请刷新列表后重试。';
  }
  if (status === 401) return '登录状态已失效，请重新登录后再管理模型。';
  if (status === 403 && error?.data?.code === 'model_not_in_plan') {
    return '当前套餐未包含该模型，请选择套餐内模型或使用自定义模型。';
  }
  if (status === 403) return '只有机器人创建者可以切换模型，请确认当前登录账号。';
  if (status === 404) return '没有找到这个机器人，它可能已被删除或解绑。';
  if (status === 409) return '机器人配置刚刚发生变化，请重新打开列表后再试。';
  if (status === 429) return '操作过于频繁，请稍等片刻再切换。';
  if (status === 503 && /encrypt|密钥加密|custom model/i.test(detail)) {
    return '云端自定义模型尚未启用安全密钥存储，请联系管理员完成配置。';
  }
  if (status === 503 && error?.data?.code === 'model_entitlement_unavailable') {
    return '套餐额度暂时无法确认，当前模型不会改变，请稍后重试。';
  }
  if (status >= 500) return '模型配置服务暂时不可用，当前模型不会改变，请稍后重试。';
  if (action === '加载') return '模型列表加载失败，请稍后重试。';
  if (action === '查询') return '暂时无法查询切换进度，页面会自动重试。';
  return '模型切换请求未完成，当前模型不会改变，请重试。';
}

export function describeModelApplyError(rawError) {
  const detail = String(rawError || '').trim();
  if (!detail) return '机器人应用新模型失败，当前仍使用原模型，请稍后重试。';
  if (/401|403|unauthori[sz]ed|api[ _-]?key|authentication|鉴权|凭证/i.test(detail)) {
    return '机器人连接模型服务时鉴权失败，请检查模型访问凭证。';
  }
  if (/402|429|rate[ _-]?limit|quota|insufficient|balance|额度|余额|限流/i.test(detail)) {
    return '所选模型当前额度不足或请求过于频繁，请检查模型额度后重试。';
  }
  if (/timeout|timed out|network|fetch failed|econn|enotfound|socket|网络|连接超时/i.test(detail)) {
    return '机器人连接模型服务超时，请检查机器人网络与模型服务。';
  }
  if (/unsupported (model|reasoning)|model not found|invalid (model|reasoning)|不支持.*(模型|推理)/i.test(detail)) {
    return '机器人无法使用所选模型或推理强度，请换一个配置重试。';
  }
  return '机器人应用新模型失败，当前仍使用原模型，请稍后重试。';
}

function ModelPanel({ tide, anchor, panel, children }) {
  useLayoutEffect(() => {
    if (!tide) return;
    const popup = panel.current;
    const viewport = window.visualViewport;
    function place() {
      const rect = anchor.current.getBoundingClientRect();
      const width = viewport?.width || window.innerWidth;
      const height = viewport?.height || window.innerHeight;
      const top = viewport?.offsetTop || 0;
      const left = viewport?.offsetLeft || 0;
      const above = rect.top - top;
      const below = top + height - rect.bottom;
      const space = Math.max(above, below);
      const overlay = space < Math.min(260, height * .6);
      const panelWidth = Math.min(352, width - 20);
      popup.style.width = panelWidth + 'px';
      popup.style.maxHeight = Math.max(0, Math.min(560, (overlay ? height : space) - 20)) + 'px';
      popup.style.left = Math.max(left + 10, Math.min(rect.left, left + width - panelWidth - 10)) + 'px';
      const y = overlay ? top + (height - popup.offsetHeight) / 2
        : above >= below ? rect.top - popup.offsetHeight - 8 : rect.bottom + 8;
      popup.style.top = Math.max(top + 8, Math.min(y, top + height - popup.offsetHeight - 8)) + 'px';
    }
    place();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
    observer?.observe(popup);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    viewport?.addEventListener('resize', place);
    viewport?.addEventListener('scroll', place);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      viewport?.removeEventListener('resize', place);
      viewport?.removeEventListener('scroll', place);
    };
  }, [tide, anchor, panel]);
  if (!tide) return children;
  return createPortal(<div ref={panel} className="q-model-panel">{children}</div>, document.body);
}

export default function BotModelSelector({ currentModelName, agentModelState, activeAgent, tide = false, onSkills, topicId = '' }) {
  const panelRef = useRef(null);
  const menuRef = useRef(null);
  const reasoningMenuRef = useRef(null);
  const expandedBranchRef = useRef(null);
  const collapseTimerRef = useRef(0);
  const activeBotUIDRef = useRef(0);
  const activeTopicIdRef = useRef('');
  const configScopeRef = useRef('');
  const selectionVersion = useRef(0);
  const reading = useRef(0);
  const saving = useRef(false);
  const activeTopicId = String(topicId || '').trim();
  const activeBotUID = Number(activeAgent?.uid || (tide && activeAgent?.id)) || 0;
  const isModelOwner = activeBotUID > 0 && (tide ? ownedTaskAgent(activeAgent) : activeAgent?.isOwner === true);
  const [modelConfig, setModelConfig] = useState(null);
  const [configScope, setConfigScope] = useState('');
  const [conversationFallback, setConversationFallback] = useState(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [expandedModelID, setExpandedModelID] = useState('');
  const [reasoningMenuStyle, setReasoningMenuStyle] = useState(null);
  const [customEditorOpen, setCustomEditorOpen] = useState(false);
  const [customDraft, setCustomDraft] = useState(EMPTY_CUSTOM_MODEL);
  const [usageState, setUsageState] = useState('idle');
  const [loading, setLoading] = useState(false);
  const [savingKey, setSavingKey] = useState('');
  const [error, setError] = useState('');
  const [applyWaitExpired, setApplyWaitExpired] = useState(false);
  const isConversationMode = configScope === 'conversation';
  const runtimeUnavailable = isModelOwner && Number(modelConfig?.uid) === activeBotUID
    && modelConfig?.management_enabled !== false && modelConfig?.runtime_supported !== true;
  const canManageModel = isModelOwner && Number(modelConfig?.uid) === activeBotUID
    && modelConfig?.management_enabled !== false && modelConfig?.runtime_supported === true
    && (!isConversationMode || modelConfig?.runtime_conversation_model_supported === true);

  const clearReasoningCollapseTimer = () => {
    if (collapseTimerRef.current) {
      window.clearTimeout(collapseTimerRef.current);
      collapseTimerRef.current = 0;
    }
  };

  const expandModelOptions = (branchID, triggerEl) => {
    clearReasoningCollapseTimer();
    if (triggerEl) expandedBranchRef.current = triggerEl;
    setExpandedModelID(branchID);
  };

  const scheduleModelOptionsCollapse = (branchID) => {
    clearReasoningCollapseTimer();
    collapseTimerRef.current = window.setTimeout(() => {
      collapseTimerRef.current = 0;
      setExpandedModelID((current) => (current === branchID ? '' : current));
    }, 140);
  };

  const collapseExpandedModelOptions = () => {
    if (!expandedModelID) return;
    clearReasoningCollapseTimer();
    setExpandedModelID('');
  };

  const loadConfig = async (uid, includeUsage, action = '加载', { silent = false, resolveScope = false } = {}) => {
    if (saving.current) return null;
    const version = selectionVersion.current;
    const id = ++reading.current;
    const topic = activeTopicIdRef.current;
    const current = () => activeBotUIDRef.current === uid
      && activeTopicIdRef.current === topic
      && version === selectionVersion.current && id === reading.current;
    const loadBotConfig = () => api.getBotModelConfig(uid, { includeUsage });
    try {
      if (!modelConfig) setLoading(true);
      if (includeUsage && !silent) setUsageState('loading');
      let nextScope = resolveScope ? '' : configScopeRef.current;
      let nextFallback = resolveScope ? null : conversationFallback;
      let config = null;
      if (topic && (resolveScope || nextScope === '')) {
        try {
          const conversation = await api.getConversationModelConfig(uid, topic);
          if (!current()) return null;
          if (conversationModelSwitchingAvailable(conversation)) {
            nextScope = 'conversation';
            nextFallback = null;
            config = conversation;
          } else {
            nextScope = 'bot';
            nextFallback = conversationModelFallback(conversation);
            config = await loadBotConfig();
          }
        } catch (conversationError) {
          if (!current()) return null;
          nextScope = 'bot';
          nextFallback = null;
          config = await loadBotConfig();
        }
      } else if (topic && nextScope === 'conversation') {
        try {
          const conversation = await api.getConversationModelConfig(uid, topic);
          if (!current()) return null;
          if (conversationModelSwitchingAvailable(conversation)) {
            config = conversation;
          } else {
            nextScope = 'bot';
            nextFallback = conversationModelFallback(conversation);
            config = await loadBotConfig();
          }
        } catch (conversationError) {
          if (!current()) return null;
          nextScope = 'bot';
          nextFallback = null;
          config = await loadBotConfig();
        }
      } else {
        config = await loadBotConfig();
      }
      if (!current()) return null;
      configScopeRef.current = nextScope;
      setConfigScope(nextScope);
      setConversationFallback(nextFallback);
      setModelConfig(config);
      if (includeUsage) setUsageState('loaded');
      setError('');
      return config;
    } catch (requestError) {
      if (current()) {
        if (includeUsage && !silent) setUsageState('error');
        setError(describeModelConfigRequestError(requestError, action));
      }
      return null;
    } finally {
      if (current()) setLoading(false);
    }
  };

  useEffect(() => {
    selectionVersion.current += 1;
    saving.current = false;
    activeBotUIDRef.current = activeBotUID;
    activeTopicIdRef.current = activeTopicId;
    configScopeRef.current = '';
    setMenuOpen(false);
    setExpandedModelID('');
    expandedBranchRef.current = null;
    setReasoningMenuStyle(null);
    setCustomEditorOpen(false);
    setCustomDraft({ ...EMPTY_CUSTOM_MODEL });
    setUsageState('idle');
    setError('');
    setApplyWaitExpired(false);
    setSavingKey('');
    setModelConfig(null);
    setConfigScope('');
    setConversationFallback(null);
    if (!isModelOwner) {
      setLoading(false);
      return undefined;
    }
    // 页面刚打开就把「配置 + 额度」一起读回来；会话级模型优先走
    // /api/conversations/model，旧运行端或旧套餐自动回落到 bot 默认层。
    setLoading(true);
    loadConfig(activeBotUID, true, '加载', { resolveScope: true });
    return undefined;
  }, [activeBotUID, isModelOwner, activeTopicId]);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const closeOnOutsidePointer = (event) => {
      const target = event.target;
      if (
        !menuRef.current?.contains(target)
        && !panelRef.current?.contains(target)
        && !(target instanceof Element
          && target.closest('.v3-custom-model-select-options.is-portal'))
      ) {
        setMenuOpen(false);
      }
    };
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
        if (panelRef.current) menuRef.current?.querySelector('button')?.focus();
      }
    };
    document.addEventListener('pointerdown', closeOnOutsidePointer);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsidePointer);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (menuOpen) return undefined;
    clearReasoningCollapseTimer();
    expandedBranchRef.current = null;
    setExpandedModelID('');
    setReasoningMenuStyle(null);
    return undefined;
  }, [menuOpen]);

  useEffect(() => {
    if (tide || !menuOpen || !expandedModelID) return undefined;
    const handleResize = () => {
      clearReasoningCollapseTimer();
      setExpandedModelID('');
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [tide, menuOpen, expandedModelID]);

  useEffect(() => () => clearReasoningCollapseTimer(), []);

  const pendingRevision = modelConfig?.status === 'pending'
    ? Number(modelConfig?.desired?.revision) || 0
    : 0;

  useEffect(() => {
    if (!canManageModel || !pendingRevision) {
      setApplyWaitExpired(false);
      return undefined;
    }
    setApplyWaitExpired(false);
    const timer = window.setTimeout(() => setApplyWaitExpired(true), APPLY_WAIT_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [activeBotUID, canManageModel, pendingRevision]);

  useEffect(() => {
    if (!canManageModel || !pendingRevision) return undefined;
    let cancelled = false;
    let timer;
    const delay = applyWaitExpired ? APPLY_SLOW_POLL_MS : APPLY_POLL_MS;
    const poll = async () => {
      if (cancelled) return;
      await loadConfig(activeBotUID, false, '查询');
      if (!cancelled) timer = window.setTimeout(poll, delay);
    };
    timer = window.setTimeout(poll, delay);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activeBotUID, applyWaitExpired, canManageModel, pendingRevision]);

  const modelApplyPending = modelConfig?.status === 'pending';
  const transitioning = Boolean(savingKey) || (modelApplyPending && !applyWaitExpired);
  const customContextWindow = formatModelContextWindowTokens(modelConfig?.custom?.context_window_tokens || 128000);
  const desiredKind = modelConfig?.desired?.kind || (modelConfig?.configured ? 'catalog' : 'local');
  const desiredModelID = modelConfig?.desired?.model_id || 'local';
  const desiredModel = modelConfig?.models?.find((model) => model.id === desiredModelID);
  const allCatalogModels = [...(modelConfig?.models || []), ...(modelConfig?.bot_models || [])];
  const botCatalogModels = isConversationMode ? (modelConfig?.bot_models || []) : [];
  const legacyBotModels = botCatalogModels.filter((model) => model.billing_mode !== 'credits');
  const botDesired = isConversationMode ? (modelConfig?.bot_desired || null) : null;
  const botDefaultModel = botCatalogModels.find((model) => model.id === botDesired?.model_id);
  const botDefaultKind = botDesired?.kind || (modelConfig?.configured ? 'catalog' : 'local');
  const botDefaultName = botDesired?.kind === 'custom'
    ? (formatModelDisplayName(modelConfig?.custom?.model) || '自定义模型')
    : botDesired?.kind === 'local'
      ? '设备本地配置'
      : formatModelDisplayName(botDefaultModel?.label || botDesired?.model_id || '');
  const conversationOverrideActive = isConversationMode && isConversationOverrideActive(modelConfig);
  const modelApplyError = modelConfig?.status === 'failed'
    ? describeModelApplyError(modelConfig.last_error)
    : '';
  const conversationBindingNotice = modelConfig?.conversation_binding_unavailable
    ? '此会话之前选择的模型已不可用，已回退到机器人默认模型。'
    : '';
  const feedback = error || modelApplyError || conversationBindingNotice || (savingKey
    ? '正在保存模型设置，请稍候。'
    : modelApplyPending
      ? applyWaitExpired
        ? '设置已保存，机器人可能正在处理任务或暂时离线；空闲或上线后会自动应用。'
        : '正在等待机器人应用新模型，期间不可重复切换。'
      : modelConfig?.quota_error || '');
  const feedbackIsError = Boolean(error || modelApplyError);

  const fallbackDisplay = useMemo(
    () => resolveConversationModelDisplay(currentModelName, agentModelState),
    [agentModelState, currentModelName],
  );
  const display = useMemo(
    () => resolveModelHeaderDisplay(modelConfig, fallbackDisplay)
      || (tide && activeBotUID > 0 ? { model: '模型与能力', title: '选择模型与能力' } : null),
    [fallbackDisplay, modelConfig, activeBotUID, tide],
  );
  const showControl = canManageModel || (tide && activeBotUID > 0);
  useLayoutEffect(() => {
    if (!tide || !menuOpen) return;
    const node = panelRef.current?.querySelector(expandedModelID
      ? '.v3-model-reasoning-menu' : '.v3-custom-model-heading, .v3-model-menu-item.selected');
    if (!expandedModelID && !customEditorOpen) {
      (node || panelRef.current?.querySelector('button:enabled'))?.focus({ preventScroll: true });
    }
    node?.scrollIntoView?.({ block: 'nearest' });
  }, [tide, menuOpen, expandedModelID, customEditorOpen]);

  useLayoutEffect(() => {
    if (tide || !menuOpen || customEditorOpen || !expandedModelID) {
      setReasoningMenuStyle(null);
      return;
    }
    const anchor = menuRef.current;
    const trigger = expandedBranchRef.current;
    const popup = reasoningMenuRef.current;
    if (!anchor || !trigger || !popup) {
      setReasoningMenuStyle(null);
      return;
    }
    const anchorRect = anchor.getBoundingClientRect();
    const triggerRect = trigger.getBoundingClientRect();
    const popupWidth = popup.offsetWidth || 210;
    const popupHeight = popup.offsetHeight || 0;
    const margin = 8;
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    let viewportLeft = triggerRect.right - 2;
    if (viewportLeft + popupWidth > viewportWidth - margin) {
      viewportLeft = triggerRect.left - popupWidth + 2;
    }
    viewportLeft = Math.max(margin, Math.min(viewportLeft, viewportWidth - popupWidth - margin));
    let viewportTop = triggerRect.top - 6;
    if (popupHeight && viewportTop + popupHeight > viewportHeight - margin) {
      viewportTop = viewportHeight - popupHeight - margin;
    }
    viewportTop = Math.max(margin, viewportTop);
    setReasoningMenuStyle({
      left: Math.round(viewportLeft - anchorRect.left),
      top: Math.round(viewportTop - anchorRect.top),
    });
  }, [tide, menuOpen, customEditorOpen, expandedModelID, modelConfig]);
  if (!display) return null;

  const saveSelection = async (payload, key) => {
    if (!canManageModel || transitioning || !key || saving.current) return;
    const version = ++selectionVersion.current;
    saving.current = true;
    setLoading(false);
    setUsageState('idle');
    const uid = activeBotUID;
    const topic = activeTopicIdRef.current;
    const saveConversation = configScopeRef.current === 'conversation' && Boolean(topic);
    setError('');
    setSavingKey(key);
    try {
      const config = saveConversation
        ? await api.updateConversationModelConfig(uid, topic, payload)
        : await api.updateBotModelConfig(uid, payload);
      if (activeBotUIDRef.current !== uid || activeTopicIdRef.current !== topic) return;
      if (version !== selectionVersion.current) {
        // The same owner or conversation was reopened while this write was in flight.
        if (!saving.current) void loadConfig(uid, false);
        return;
      }
      setModelConfig(config);
      setMenuOpen(false);
      setExpandedModelID('');
      setCustomEditorOpen(false);
      setCustomDraft((current) => ({ ...current, api_key: '' }));
    } catch (requestError) {
      if (activeBotUIDRef.current === uid && activeTopicIdRef.current === topic
        && selectionVersion.current === version) {
        setError(describeModelConfigRequestError(requestError));
      }
    } finally {
      if (activeBotUIDRef.current === uid && activeTopicIdRef.current === topic
        && selectionVersion.current === version) {
        saving.current = false;
        setSavingKey('');
      }
    }
  };

  const saveCatalogSelection = (modelID, reasoningEffort = '') => saveSelection({
    kind: modelID === 'local' ? 'local' : 'catalog',
    model_id: modelID,
    reasoning_effort: reasoningEffort,
  }, `${modelID}:${reasoningEffort}`);

  const saveInheritSelection = () => saveSelection({ kind: 'inherit' }, 'inherit');

  const saveBotDefaultSelection = async (payload, key) => {
    if (!canManageModel || transitioning || !key || saving.current) return;
    const version = ++selectionVersion.current;
    saving.current = true;
    setLoading(false);
    setUsageState('idle');
    const uid = activeBotUID;
    const topic = activeTopicIdRef.current;
    setError('');
    setSavingKey(key);
    try {
      await api.updateBotModelConfig(uid, payload);
      if (activeBotUIDRef.current !== uid || activeTopicIdRef.current !== topic) return;
      let config;
      if (configScopeRef.current === 'conversation' && topic) {
        config = conversationOverrideActive
          ? await api.updateConversationModelConfig(uid, topic, { kind: 'inherit' })
          : await api.getConversationModelConfig(uid, topic);
      } else {
        config = await api.getBotModelConfig(uid, { includeUsage: false });
      }
      if (activeBotUIDRef.current !== uid || activeTopicIdRef.current !== topic) return;
      if (version !== selectionVersion.current) {
        if (!saving.current) void loadConfig(uid, false);
        return;
      }
      setModelConfig(config);
      setMenuOpen(false);
      setExpandedModelID('');
      setCustomEditorOpen(false);
      setCustomDraft((current) => ({ ...current, api_key: '' }));
    } catch (requestError) {
      if (activeBotUIDRef.current === uid && activeTopicIdRef.current === topic
        && selectionVersion.current === version) {
        setError(describeModelConfigRequestError(requestError));
        saving.current = false;
        setSavingKey('');
        void loadConfig(uid, false);
      }
    } finally {
      if (activeBotUIDRef.current === uid && activeTopicIdRef.current === topic
        && selectionVersion.current === version) {
        saving.current = false;
        setSavingKey('');
      }
    }
  };

  const saveBotDefaultCatalog = (modelID, reasoningEffort = '') => saveBotDefaultSelection({
    kind: 'catalog',
    model_id: modelID,
    reasoning_effort: reasoningEffort,
  }, `default:${modelID}:${reasoningEffort}`);

  const saveBotDefaultLocal = () => saveBotDefaultSelection({
    kind: 'local',
    model_id: 'local',
  }, 'default:local');

  const openCustomEditor = () => {
    setExpandedModelID('');
    setCustomDraft(customDraftFromConfig(modelConfig));
    setCustomEditorOpen(true);
  };

  const saveCustomModel = (event) => {
    event.preventDefault();
    if (tide) event.stopPropagation();
    if (!customDraft.api_base.trim() || !customDraft.model.trim()) {
      setError('请完整填写 API Base 和模型名称。');
      return;
    }
    if (!modelConfig?.custom?.api_key_configured && !customDraft.api_key.trim()) {
      setError('首次保存自定义模型时需要填写 API Key。');
      return;
    }
    const custom = {
      protocol: customDraft.protocol,
      api_base: customDraft.api_base.trim(),
      model: customDraft.model.trim(),
      api_key: customDraft.api_key.trim(),
      reasoning_effort: customDraft.reasoning_effort,
    };
    const contextWindow = Number(customDraft.context_window_tokens);
    if (Number.isFinite(contextWindow) && contextWindow > 0) {
      custom.context_window_tokens = contextWindow;
    }
    const payload = { kind: 'custom', model_id: 'custom', custom };
    if (isConversationMode) saveBotDefaultSelection(payload, `custom:${custom.model}`);
    else saveSelection(payload, `custom:${custom.model}`);
  };

  const openMenu = () => {
    if (transitioning) return;
    const next = !menuOpen;
    setMenuOpen(next);
    // 已经持有额度时不切回「额度同步中」：静默刷新，旧数值留到新响应返回。
    if (next && isModelOwner) loadConfig(activeBotUID, true, '加载', {
      silent: usageState === 'loaded',
      resolveScope: !configScopeRef.current,
    });
  };

  const renderReasoningOptions = (model, { selected, selectedReasoningEffort, onSelect }) => {
    const efforts = model.reasoning_efforts || [];
    const available = model.available !== false;
    const hasReasoning = available && efforts.length > 0;
    const hasVision = available && model.vision === true;
    const modelLabel = formatModelDisplayName(model.label || model.id);
    return (
      <>
        {hasReasoning && (
          <>
            <div className="v3-model-reasoning-title">推理强度</div>
            {efforts.map((effort) => {
              const effortSelected = selected && selectedReasoningEffort === effort;
              return (
                <button
                  type="button"
                  key={effort}
                  className={`v3-model-reasoning-item ${effortSelected ? 'selected' : ''}`}
                  role="menuitem"
                  onClick={() => onSelect(model.id, effort)}
                  disabled={transitioning}
                >
                  <span>{reasoningEffortLabel(effort)}</span>
                  {effortSelected && <Check size={14} />}
                </button>
              );
            })}
          </>
        )}
        {hasVision && (
          <>
            <div className="v3-model-reasoning-title">视觉</div>
            <div
              className="v3-model-reasoning-item is-readonly"
              role="note"
              aria-label={`${modelLabel} 视觉理解`}
            >
              <span>视觉理解 · 图片输入自动启用</span>
              <Check size={14} aria-hidden="true" />
            </div>
          </>
        )}
      </>
    );
  };

  const renderModelBranch = (model, {
    keyPrefix,
    selected,
    selectedReasoningEffort = '',
    onSelect,
    quotaError = modelConfig?.quota_error,
  }) => {
    const efforts = model.reasoning_efforts || [];
    const available = model.available !== false;
    const hasReasoning = available && efforts.length > 0;
    const hasVision = available && model.vision === true;
    const hasOptions = hasReasoning || hasVision;
    const modelLabel = formatModelDisplayName(model.label || model.id);
    const defaultReasoningEffort = model.default_reasoning_effort || efforts[0] || '';
    const branchID = `${keyPrefix}:${model.id}`;
    return (
      <div
        key={branchID}
        className="v3-model-menu-branch"
        onMouseEnter={(event) => {
          if (!tide && hasOptions) expandModelOptions(branchID, event.currentTarget);
        }}
        onMouseLeave={() => {
          if (!tide && hasOptions) scheduleModelOptionsCollapse(branchID);
        }}
      >
        <button
          type="button"
          className={`v3-model-menu-item ${selected ? 'selected' : ''} ${available ? '' : 'unavailable'}`.trim()}
          role="menuitem"
          aria-haspopup={hasOptions && (!tide || selected) ? 'menu' : undefined}
          aria-expanded={hasOptions && (!tide || selected) ? expandedModelID === branchID : undefined}
          onFocus={(event) => {
            if (!tide && hasOptions) {
              expandModelOptions(branchID, event.currentTarget.closest('.v3-model-menu-branch'));
            }
          }}
          onClick={(event) => {
            if (!available) return;
            if (hasOptions && selected) {
              if (tide) {
                setExpandedModelID(tide && expandedModelID === branchID ? '' : branchID);
              } else {
                expandModelOptions(branchID, event.currentTarget.closest('.v3-model-menu-branch'));
              }
              return;
            }
            onSelect(model.id, defaultReasoningEffort);
          }}
          disabled={transitioning || !available}
        >
          <span>
            <strong>{modelLabel}</strong>
            <small className={`v3-model-menu-quota ${available ? modelQuotaTone(model.quota) : 'muted'}`.trim()}>
              {available
                ? modelQuotaLabel(model.quota, quotaError ? 'error' : usageState, model.billing_mode)
                : model.unavailable_reason || '当前套餐暂不可用'}
            </small>
          </span>
          {!tide && hasOptions ? <ChevronRight size={15} /> : selected && <Check size={15} />}
        </button>
        {tide && hasOptions && <button type="button" className="q-model-options"
          aria-expanded={expandedModelID === branchID} aria-haspopup="menu" role="menuitem"
          aria-label={modelLabel + ' 模型能力'} disabled={transitioning}
          onClick={() => setExpandedModelID(expandedModelID === branchID ? '' : branchID)}>
          能力 <ChevronDown size={13}/>
        </button>}
        {tide && hasOptions && expandedModelID === branchID && (
          <div className="v3-model-reasoning-menu" role="menu" aria-label={`${modelLabel} 模型能力`}>
            {renderReasoningOptions(model, { selected, selectedReasoningEffort, onSelect })}
          </div>
        )}
      </div>
    );
  };

  const expandedBranch = !tide && expandedModelID.includes(':') ? (() => {
    const separator = expandedModelID.indexOf(':');
    const keyPrefix = expandedModelID.slice(0, separator);
    const modelID = expandedModelID.slice(separator + 1);
    if (keyPrefix === 'conversation') {
      const model = (modelConfig?.models || []).find((entry) => entry.id === modelID);
      if (!model) return null;
      const available = model.available !== false;
      const hasOptions = available && ((model.reasoning_efforts || []).length > 0 || model.vision === true);
      if (!hasOptions) return null;
      return {
        model,
        selected: isConversationMode
          ? conversationOverrideActive && desiredKind === 'catalog' && desiredModelID === model.id
          : desiredKind === 'catalog' && desiredModelID === model.id,
        selectedReasoningEffort: modelConfig?.desired?.reasoning_effort || '',
        onSelect: saveCatalogSelection,
        modelLabel: formatModelDisplayName(model.label || model.id),
      };
    }
    if (keyPrefix === 'default' && isConversationMode) {
      const model = legacyBotModels.find((entry) => entry.id === modelID);
      if (!model) return null;
      const available = model.available !== false;
      const hasOptions = available && ((model.reasoning_efforts || []).length > 0 || model.vision === true);
      if (!hasOptions) return null;
      return {
        model,
        selected: !conversationOverrideActive && botDefaultKind === 'catalog' && botDesired?.model_id === model.id,
        selectedReasoningEffort: botDesired?.reasoning_effort || '',
        onSelect: saveBotDefaultCatalog,
        modelLabel: formatModelDisplayName(model.label || model.id),
      };
    }
    return null;
  })() : null;

  const displayedSelection = activeCloudSelection(modelConfig);
  const displayedCatalogModel = displayedSelection?.kind === 'catalog'
    ? allCatalogModels.find((model) => model.id === displayedSelection.model_id)
    : null;
  const cloudSelectionActive = displayedSelection && displayedSelection.kind !== 'local';
  const headerSource = display.meta === '自备模型'
    ? display.meta
    : (conversationOverrideActive ? '本会话' : '');
  const conversationFallbackHint = conversationFallback?.kind === 'runtime'
    ? `${conversationFallback.runtimeVersion ? `当前 XiaoBa 版本 ${conversationFallback.runtimeVersion}` : '当前 XiaoBa 版本较旧或尚未上报版本'}，暂不支持按会话切换；这里的切换会更新该员工的默认模型，升级到 ${conversationFallback.minVersion} 后可单独设置本会话。`
    : conversationFallback?.kind === 'plan'
      ? '当前套餐暂不支持按会话单独切换；这里的切换会更新该员工的默认模型。'
      : '';
  const headerContext = cloudSelectionActive
    ? displayedSelection.kind === 'custom'
      ? customContextWindow
      : displayedCatalogModel
        ? formatModelContextWindowTokens(displayedCatalogModel.context_window_tokens)
        : ''
    : '';
  const headerReasoning = reasoningEffortLabel(cloudSelectionActive
    ? displayedSelection.kind === 'custom'
      ? modelConfig?.custom?.reasoning_effort || ''
      : displayedSelection.reasoning_effort || displayedCatalogModel?.default_reasoning_effort || ''
    : agentModelState?.summary?.reasoning_effort || '');
  const applyState = runtimeUnavailable
    ? '暂时无法切换'
    : savingKey
      ? '保存中'
      : modelConfig?.status === 'failed'
        ? '切换失败'
        : modelApplyPending
          ? applyWaitExpired ? '待应用' : '切换中'
          : '';
  const displayTitle = [
    display.title,
    headerContext ? `上下文 ${headerContext}` : '',
    applyState ? `状态 ${applyState}` : '',
  ].filter(Boolean).join('；');
  const accessibleStatus = [
    display.model,
    headerReasoning ? `推理强度 ${headerReasoning}` : '',
    headerSource,
    applyState,
  ].filter(Boolean).join('；');
  const statusContents = (
    <>
      <span className="v3-current-model-name">{display.model}</span>
      {headerReasoning && <span className="v3-model-reasoning-strength">{headerReasoning}</span>}
      {headerSource && <span className="v3-model-quota muted">{headerSource}</span>}
      {showControl && (transitioning
        ? <Loader2 className="v3-model-switch-spinner" size={14} aria-hidden="true" />
        : <ChevronDown className="v3-model-menu-chevron" size={14} aria-hidden="true" />)}
    </>
  );

  return (
    <div ref={menuRef} className="v3-model-menu-anchor">
      {showControl ? (
        <button
          type="button"
          className="v3-local-assistant-status v3-model-status-button"
          aria-label={`${accessibleStatus}，切换模型`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-busy={transitioning}
          title={feedback || displayTitle}
          onClick={openMenu}
          disabled={transitioning}
        >
          {statusContents}
        </button>
      ) : (
        <div
          className="v3-local-assistant-status"
          aria-label={accessibleStatus}
          title={runtimeUnavailable ? modelConfig.runtime_unavailable_reason || RUNTIME_UNAVAILABLE_REASON : displayTitle}
        >
          {statusContents}
        </div>
      )}

      {showControl && menuOpen && (
        <>
        <ModelPanel tide={tide} panel={panelRef} anchor={menuRef}>
        <div
          className={`v3-model-menu ${customEditorOpen ? 'custom-open' : ''}`}
          role="menu"
          aria-label="选择运行模型"
          onScroll={tide ? undefined : collapseExpandedModelOptions}
        >
          {tide && !customEditorOpen && <div className="q-model-head">
            <strong>模型与能力</strong>
            {onSkills && <button type="button" onClick={() => { setMenuOpen(false); onSkills(); }}>管理技能 ↗</button>}
          </div>}
          {isConversationMode && !customEditorOpen && (
            <div className="v3-model-scope-note" role="note">
              仅作用于当前会话；其他会话继续使用各自的模型设置。会话级暂支持 OpenAI Responses 模型，MiniMax、GLM 等请在下方设为员工默认。
            </div>
          )}
          {conversationFallbackHint && !loading && !customEditorOpen && (
            <div className="v3-model-scope-note" role="note">{conversationFallbackHint}</div>
          )}
          {loading && !modelConfig ? (
            <div className="v3-model-menu-message">正在加载模型...</div>
          ) : !canManageModel ? (
            <div className="v3-model-menu-message">
              {!isModelOwner ? '只有机器人的所有者可以更换模型。'
                : runtimeUnavailable ? modelConfig.runtime_unavailable_reason || RUNTIME_UNAVAILABLE_REASON
                  : modelConfig?.management_enabled === false ? '当前账号暂未开放云端模型设置。'
                    : '暂时无法读取模型配置。'}
              {isModelOwner && <button type="button" disabled={loading}
                onClick={() => loadConfig(activeBotUID, true, '加载', { resolveScope: true })}>重新读取</button>}
            </div>
          ) : customEditorOpen ? (
            <form className="v3-custom-model-editor" onSubmit={saveCustomModel}>
              <div className="v3-custom-model-heading">
                <button
                  type="button"
                  aria-label="返回模型列表"
                  title="返回模型列表"
                  onClick={() => {
                    setCustomEditorOpen(false);
                    requestAnimationFrame(() => (panelRef.current || menuRef.current)?.querySelector('.v3-custom-model-entry')?.focus());
                  }}
                >
                  <ArrowLeft size={16} aria-hidden="true" />
                </button>
                <span>自定义模型</span>
              </div>
              <div className="v3-custom-model-field">
                <span>API 协议</span>
                <CustomSelect
                  ariaLabel="API 协议"
                  value={customDraft.protocol}
                  onValueChange={(protocol) => setCustomDraft({ ...customDraft, protocol })}
                >
                  {CUSTOM_PROTOCOLS.map((protocol) => <option key={protocol.value} value={protocol.value}>{protocol.label}</option>)}
                </CustomSelect>
              </div>
              <label>
                <span>API Base</span>
                <input type="url" required placeholder="https://api.example.com/v1" value={customDraft.api_base} onChange={(event) => setCustomDraft({ ...customDraft, api_base: event.target.value })} />
              </label>
              <label>
                <span>模型名称</span>
                <input required placeholder="model-name" value={customDraft.model} onChange={(event) => setCustomDraft({ ...customDraft, model: event.target.value })} />
              </label>
              <label>
                <span>API Key</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  placeholder={modelConfig?.custom?.api_key_configured ? `已配置 ${modelConfig.custom.api_key_hint || ''}，留空不修改` : '首次配置必填'}
                  value={customDraft.api_key}
                  onChange={(event) => setCustomDraft({ ...customDraft, api_key: event.target.value })}
                />
              </label>
              <div className="v3-custom-model-field">
                <span>上下文大小（Token）</span>
                <CustomSelect
                  ariaLabel="上下文大小"
                  value={customDraft.context_window_tokens}
                  onValueChange={(contextWindowTokens) => setCustomDraft({ ...customDraft, context_window_tokens: contextWindowTokens })}
                >
                  {customContextWindowOptions(customDraft.context_window_tokens).map((tokens) => (
                    <option key={tokens} value={tokens}>{formatModelContextWindowTokens(tokens)}</option>
                  ))}
                </CustomSelect>
              </div>
              <div className="v3-custom-model-field">
                <span>推理强度</span>
                <CustomSelect
                  ariaLabel="推理强度"
                  placement="top"
                  value={customDraft.reasoning_effort}
                  onValueChange={(reasoningEffort) => setCustomDraft({ ...customDraft, reasoning_effort: reasoningEffort })}
                >
                  {CUSTOM_REASONING_EFFORTS.map((effort) => <option key={effort || 'default'} value={effort}>{effort ? reasoningEffortLabel(effort) : '使用接口默认'}</option>)}
                </CustomSelect>
              </div>
              <button type="submit" className="v3-custom-model-save" disabled={transitioning}>
                {savingKey ? <Loader2 className="v3-model-switch-spinner" size={14} /> : <Check size={14} />}
                保存并切换
              </button>
            </form>
          ) : (
            <>
              {isConversationMode && (
                <button
                  type="button"
                  className={`v3-model-menu-item ${!conversationOverrideActive ? 'selected' : ''}`}
                  role="menuitem"
                  onClick={saveInheritSelection}
                  disabled={transitioning}
                >
                  <span>
                    <strong>跟随机器人默认模型</strong>
                    <small>{conversationOverrideActive
                      ? `切回该员工的默认模型${botDefaultName ? `（${botDefaultName}）` : ''}`
                      : `当前会话未单独指定模型${botDefaultName ? ` · 默认：${botDefaultName}` : ''}`}</small>
                  </span>
                  {!conversationOverrideActive && <Check size={15} aria-hidden="true" />}
                </button>
              )}
              {!isConversationMode && (
                <button
                  type="button"
                  className={`v3-model-menu-item ${desiredKind === 'local' ? 'selected' : ''}`}
                  role="menuitem"
                  onClick={() => saveCatalogSelection('local')}
                  disabled={transitioning}
                >
                  <span><strong>设备本地配置</strong><small>沿用桌面端当前模型</small></span>
                  {desiredKind === 'local' && <Check size={15} aria-hidden="true" />}
                </button>
              )}
              {(modelConfig?.models || []).map((model) => renderModelBranch(model, {
                keyPrefix: 'conversation',
                selected: isConversationMode
                  ? conversationOverrideActive && desiredKind === 'catalog' && desiredModelID === model.id
                  : desiredKind === 'catalog' && desiredModelID === model.id,
                selectedReasoningEffort: modelConfig?.desired?.reasoning_effort || '',
                onSelect: saveCatalogSelection,
              }))}
              {isConversationMode && (
                <>
                  <div className="v3-model-section-title">员工默认 · 旧套餐与其他</div>
                  <div className="v3-model-scope-note" role="note">
                    以下选项会更新该员工的默认模型，并让当前会话跟随默认；旧套餐模型继续使用旧套餐额度。
                  </div>
                  {legacyBotModels.map((model) => renderModelBranch(model, {
                    keyPrefix: 'default',
                    selected: !conversationOverrideActive && botDefaultKind === 'catalog' && botDesired?.model_id === model.id,
                    selectedReasoningEffort: botDesired?.reasoning_effort || '',
                    onSelect: saveBotDefaultCatalog,
                  }))}
                  <button
                    type="button"
                    className={`v3-model-menu-item ${!conversationOverrideActive && botDefaultKind === 'local' ? 'selected' : ''}`}
                    role="menuitem"
                    onClick={saveBotDefaultLocal}
                    disabled={transitioning}
                  >
                    <span><strong>设备本地配置</strong><small>设为员工默认 · 当前会话将跟随默认</small></span>
                    {!conversationOverrideActive && botDefaultKind === 'local' && <Check size={15} aria-hidden="true" />}
                  </button>
                  <button
                    type="button"
                    className={`v3-model-menu-item v3-custom-model-entry ${!conversationOverrideActive && botDefaultKind === 'custom' ? 'selected' : ''}`}
                    role="menuitem"
                    onClick={openCustomEditor}
                    disabled={transitioning || modelConfig?.custom_supported === false}
                  >
                    <span>
                      <strong>自定义模型</strong>
                      <small>{modelConfig?.custom_unavailable_reason
                        ? modelConfig.custom_unavailable_reason
                        : modelConfig?.custom_supported === false
                          ? '云端自定义模型暂不可用'
                        : modelConfig?.custom?.api_key_configured
                          ? `${modelConfig.custom.model} · 凭证 ${modelConfig.custom.api_key_hint}${customContextWindow ? ` · 上下文 ${customContextWindow}` : ''}`
                          : '设为员工默认 · 配置自己的 API 地址、模型和密钥'}</small>
                    </span>
                    <Settings2 size={15} />
                  </button>
                </>
              )}
              {!isConversationMode && (
                <button
                  type="button"
                  className={`v3-model-menu-item v3-custom-model-entry ${desiredKind === 'custom' ? 'selected' : ''}`}
                  role="menuitem"
                  onClick={openCustomEditor}
                  disabled={transitioning || modelConfig?.custom_supported === false}
                >
                  <span>
                    <strong>自定义模型</strong>
                    <small>{modelConfig?.custom_unavailable_reason
                      ? modelConfig.custom_unavailable_reason
                      : modelConfig?.custom_supported === false
                        ? '云端自定义模型暂不可用'
                      : modelConfig?.custom?.api_key_configured
                        ? `${modelConfig.custom.model} · 凭证 ${modelConfig.custom.api_key_hint}${customContextWindow ? ` · 上下文 ${customContextWindow}` : ''}`
                        : '配置自己的 API 地址、模型和密钥'}</small>
                  </span>
                  <Settings2 size={15} />
                </button>
              )}
            </>
          )}
          {feedback && (
            <div className={`v3-model-menu-feedback ${feedbackIsError ? 'error' : ''}`} role="status">
              {feedbackIsError && <AlertCircle size={14} />}
              <span>{feedback}</span>
            </div>
          )}
        </div>
        </ModelPanel>
        {!tide && expandedBranch && (
          <div
            ref={reasoningMenuRef}
            className="v3-model-reasoning-menu"
            role="menu"
            aria-label={`${expandedBranch.modelLabel} 模型能力`}
            style={reasoningMenuStyle || { left: 0, top: 0, visibility: 'hidden' }}
            onMouseEnter={clearReasoningCollapseTimer}
            onMouseLeave={() => scheduleModelOptionsCollapse(expandedModelID)}
          >
            {renderReasoningOptions(expandedBranch.model, {
              selected: expandedBranch.selected,
              selectedReasoningEffort: expandedBranch.selectedReasoningEffort,
              onSelect: expandedBranch.onSelect,
            })}
          </div>
        )}
        </>
      )}
    </div>
  );
}
