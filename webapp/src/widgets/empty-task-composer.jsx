import { ownedTaskAgent, taskModelEnabled } from '../utils/tide-model-policy';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import CommandPalette, { commandMatchesDraft } from './command-palette';
import { SavedPromptButton, useSavedPrompts } from './saved-prompts';
import AgentProfileView from '../views/agent-profile-view';
import { CircleAlert, Image, Smartphone } from 'lucide-react';
import { FileText, Plus, X } from './desktop-icons';
import { api } from '../api';
import { readStorageValue, removeStorageValue, writeStorageValue } from '../utils/storage-access';
import { insertTranscriptAtSelection } from '../utils/composer-transcript';
import { taskAgentName } from '../utils/empty-task-greeting';
import { readLastTaskAgent, rememberLastTaskAgent } from '../utils/agent-task-topic';
import {
  firstSendStorageKey,
  invalidateComposerDraftRevision,
  isComposerDraftRevisionCurrent,
  markComposerDraftMutation,
  markComposerPhoneUploadIgnoredFileKey,
  NEW_TASK_DRAFT_KEY,
  persistComposerDraftStore,
  readComposerAttachmentDraft,
  readComposerDraftMutationRevision,
  readComposerDraftRevision,
  readComposerInputDraft,
  readComposerTaskContextDraft,
  readComposerPhoneUploadIgnoredFileKeys,
  readComposerPhoneUploadSession,
  subscribeComposerDraftStore,
  writeComposerAttachmentDraft,
  writeComposerTaskContextDraft,
  writeComposerInputDraft,
  writeComposerPhoneUploadSession,
} from '../utils/composer-draft-storage';
import {
  IMAGE_UPLOAD_ACCEPT,
  MAX_ATTACHMENT_SIZE,
  MAX_ATTACHMENT_SIZE_MB,
  formatUploadErrorMessage,
  inferAttachmentType,
  validateImageUpload,
} from '../utils/upload-rules';
import ChatComposer from './chat-composer';
import WorkbenchAttachmentButton from './workbench-attachment-button';
import QRCode from './qr-code';

const MAX_DROPPED_FILES = 200;
const PHONE_UPLOAD_POLL_INTERVAL_MS = 2000;
const AGENT_WHEEL_ROW_HEIGHT = 28;
const AGENT_WHEEL_TOUCHPAD_STEP_PX = 68;
const AGENT_WHEEL_GESTURE_GAP_MS = 180;
const AGENT_PREFERENCE_TIMEOUT_MS = 700;
const AGENT_ROSTER_TIMEOUT_MS = 10_000;

async function readOptionalAgentPreference(request) {
  let timer;
  const fallback = new Promise(resolve => { timer = setTimeout(resolve, AGENT_PREFERENCE_TIMEOUT_MS, null); });
  try {
    return await Promise.race([request.catch(() => null), fallback]);
  } finally {
    clearTimeout(timer);
  }
}

function agentWheelAppearance(distance, pixelOffset = 0) {
  const limitedDistance = Math.max(-2, Math.min(2, distance));
  const angleDegrees = limitedDistance * 24;
  const angle = angleDegrees * Math.PI / 180;
  const radius = AGENT_WHEEL_ROW_HEIGHT / (24 * Math.PI / 180);
  const arcOffset = Math.sin(angle) * radius - limitedDistance * AGENT_WHEEL_ROW_HEIGHT;
  const depth = (Math.cos(angle) - 1) * radius;
  const progress = Math.abs(limitedDistance) / 2;
  const falloff = progress * progress * (3 - 2 * progress);
  return {
    opacity: 1 - 0.82 * falloff,
    transform: `translateY(${pixelOffset}px) perspective(360px) translate3d(0, ${arcOffset}px, ${depth}px) rotateX(${-angleDegrees}deg) scale(${1 - 0.08 * falloff})`,
  };
}

function updateAgentWheelAppearance(track, scrollTop) {
  const position = scrollTop / AGENT_WHEEL_ROW_HEIGHT;
  // Offset the browser's rounded scroll position so the visual wheel can keep
  // moving through fractional pixels, including on scaled Windows displays.
  const pixelOffset = track.scrollTop - scrollTop;
  Array.from(track.children).forEach((option, index) => {
    const appearance = agentWheelAppearance(index - position, pixelOffset);
    option.style.opacity = appearance.opacity;
    option.style.transform = appearance.transform;
  });
}

// A shared assistant runs remotely for the viewer even when its owner
// self-hosts it. is_cloud describes platform hosting, not local availability.
const isRemoteTaskAgent = (agent) => agent.relation === 'friend'
  || agent.is_cloud === true || Boolean(agent.tenant_name);

const sortAgentsForNewTask = (agents) => [...agents].sort((left, right) => {
  const cloudPriority = Number(isRemoteTaskAgent(right)) - Number(isRemoteTaskAgent(left));
  if (cloudPriority) return cloudPriority;
  const ownerPriority = Number(right.relation === 'owner' || right.is_owner === true)
    - Number(left.relation === 'owner' || left.is_owner === true);
  if (ownerPriority) return ownerPriority;
  return (Date.parse(right.added_at) || 0) - (Date.parse(left.added_at) || 0);
});
const AUTHENTICATION_MESSAGE = '登录验证未通过，请重新登录。';
const UPLOAD_AUTHENTICATION_MESSAGE = '登录验证未通过，请重新登录后重试上传。';
const isAuthenticationError = (error) => Number(error?.status) === 401
  || /^unauthorized$/i.test(String(error?.message || '').trim());

export default function EmptyTaskComposer({
  userId,
  heading = null,
  tide = false,
  className = 'cc-empty-composer-wrap',
  placeholder = '输入指令，我帮您完成',
  initialAgent,
  composerDraftStore,
  draftKey = NEW_TASK_DRAFT_KEY,
  onSelectedAgentChange,
  onResolveAgentTopic,
  onActivateTopic,
  onAcquireTaskTransition,
  voiceInputAvailable,
  createVoiceSession,
  modelInfo = null,
}) {
  const normalizedDraftKey = String(draftKey || NEW_TASK_DRAFT_KEY);
  // Components used outside TinodeWeb may not receive the shared store. Keep
  // a per-instance revision object anyway so late callbacks cannot resurrect a
  // cleared local draft in that mode.
  const localRevisionStoreRef = useRef({});
  const revisionStore = composerDraftStore || localRevisionStoreRef.current;
  const initialDraftInput = readComposerInputDraft(composerDraftStore, normalizedDraftKey);
  const initialDraftAttachments = readComposerAttachmentDraft(composerDraftStore, normalizedDraftKey);
  const initialPhoneUploadSession = readComposerPhoneUploadSession(
    composerDraftStore,
    normalizedDraftKey,
  );
  const [input, setInput] = useState(initialDraftInput);
  const savedPrompts = useSavedPrompts(userId);
  const [promptIndex, setPromptIndex] = useState(-1);
  const matches = promptIndex < 0 ? [] : commandMatchesDraft(input, savedPrompts.rows, false)?.commands || [];
  const initialAgentId = agentKey(initialAgent);
  const [agents, setAgents] = useState(() => initialAgentId ? [initialAgent] : []);
  const [agentsLoading, setAgentsLoading] = useState(true);
  const [agentsError, setAgentsError] = useState(null);
  const [selectedAgentId, setSelectedAgentId] = useState(initialAgentId);
  const [profileAgent, setProfileAgent] = useState(null);
  const profileTriggerRef = useRef(null);
  const [attachmentMenuOpen, setAttachmentMenuOpen] = useState(false);
  const [pendingAttachments, setPendingAttachments] = useState(initialDraftAttachments);
  const [attachmentStatus, setAttachmentStatus] = useState(null);
  const [isUploadingAttachment, setIsUploadingAttachment] = useState(false);
  const [isDragActive, setIsDragActive] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [phoneUploadDialogOpen, setPhoneUploadDialogOpen] = useState(false);
  const [phoneUploadSession, setPhoneUploadSession] = useState(initialPhoneUploadSession);
  const [phoneUploadError, setPhoneUploadError] = useState('');

  const textareaRef = useRef(null);
  const agentScrollRef = useRef(null);
  const agentWheelScrollingRef = useRef(false);
  const agentWheelTimerRef = useRef(null);
  const agentWheelFrameRef = useRef(null);
  const agentWheelTargetRef = useRef(null);
  const imageInputRef = useRef(null);
  const fileInputRef = useRef(null);
  const mountedRef = useRef(true);
  const inputValueRef = useRef(initialDraftInput);
  const initialAgentRef = useRef(initialAgent);
  const agentsRef = useRef(initialAgentId ? [initialAgent] : []);
  const agentLoadRef = useRef(null);
  const rosterLoadedRef = useRef(false);
  const selectedAgentIdRef = useRef(initialAgentId);
  const pendingAttachmentsRef = useRef(initialDraftAttachments);
  const dragDepthRef = useRef(0);
  const sendInFlightRef = useRef(false);
  const pendingFirstSend = useRef(null);
  const phoneUploadSessionRef = useRef(initialPhoneUploadSession);
  const phoneUploadFileKeysRef = useRef(new Set());
  const phoneUploadSyncRef = useRef(null);
  const sentDraftRef = useRef(false);

  useEffect(() => {
    return () => clearTimeout(agentWheelTimerRef.current);
  }, []);

  useLayoutEffect(() => {
    if (agentWheelScrollingRef.current || !agentScrollRef.current) return;
    const index = agents.findIndex((agent) => agentKey(agent) === String(selectedAgentId || ''));
    if (index >= 0) {
      agentScrollRef.current.scrollTop = index * AGENT_WHEEL_ROW_HEIGHT;
      updateAgentWheelAppearance(agentScrollRef.current, index * AGENT_WHEEL_ROW_HEIGHT);
    }
  }, [agents, selectedAgentId]);

  const selectAgent = useCallback((agent) => {
    if (isSubmitting || !agent) return;
    clearTimeout(agentWheelTimerRef.current);
    agentWheelScrollingRef.current = false;
    cancelAnimationFrame(agentWheelFrameRef.current);
    agentWheelFrameRef.current = null;
    agentWheelTargetRef.current = null;
    const index = agentsRef.current.findIndex((candidate) => agentKey(candidate) === agentKey(agent));
    if (agentScrollRef.current && index >= 0) {
      agentScrollRef.current.scrollTop = index * AGENT_WHEEL_ROW_HEIGHT;
      updateAgentWheelAppearance(agentScrollRef.current, index * AGENT_WHEEL_ROW_HEIGHT);
    }
    const key = agentKey(agent);
    if (key === String(selectedAgentIdRef.current || '')) return;
    selectedAgentIdRef.current = key;
    setSelectedAgentId(key);
    setAttachmentStatus(null);
  }, [isSubmitting]);

  const confirmCenteredAgent = useCallback(() => {
    const track = agentScrollRef.current;
    if (!track || agentsRef.current.length === 0) return null;
    const index = Math.max(0, Math.min(agentsRef.current.length - 1,
      Math.round(track.scrollTop / AGENT_WHEEL_ROW_HEIGHT)));
    const agent = agentsRef.current[index];
    selectAgent(agent);
    return agent;
  }, [selectAgent]);

  useEffect(() => {
    const track = agentScrollRef.current;
    if (!track) return undefined;
    let lastWheelTime = 0;
    let lastWheelDirection = 1;
    let previousFrameTime = 0;
    let wheelPosition = track.scrollTop;
    let wheelTickDelta = 0;
    let lastInputTime = -Infinity;
    let lastInputDirection = 0;
    let touchpadDistance = 0;
    let touchpadUntil = 0;
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const animateWheel = (time) => {
      const elapsed = Math.min(64, time - previousFrameTime);
      previousFrameTime = time;
      const settling = time - lastWheelTime >= 100;
      agentWheelTargetRef.current = Math.min(agentWheelTargetRef.current,
        Math.max(0, (agentsRef.current.length - 1) * AGENT_WHEEL_ROW_HEIGHT));
      // Keep fractional motion between frames. Browsers can round scrollTop
      // to physical pixels, which otherwise stalls the last few pixels.
      const distance = agentWheelTargetRef.current - wheelPosition;
      wheelPosition += reducedMotion?.matches || Math.abs(distance) <= 0.05
        ? distance : distance * (1 - Math.exp(-elapsed / 22));
      track.scrollTop = wheelPosition;
      updateAgentWheelAppearance(track, wheelPosition);
      if (settling && Math.abs(agentWheelTargetRef.current - wheelPosition) <= 0.05) {
        track.scrollTop = agentWheelTargetRef.current;
        confirmCenteredAgent();
        return;
      }
      agentWheelFrameRef.current = requestAnimationFrame(animateWheel);
    };
    const handleWheel = (event) => {
      if (event.ctrlKey || !event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      event.preventDefault();
      if (isSubmitting || agentsRef.current.length === 0) return;
      const now = performance.now();
      const direction = Math.sign(event.deltaY);
      const nativeDelta = Math.abs(event.wheelDeltaY || event.wheelDelta || 0);
      // WheelEvent has no device type. Recognize native notches (including
      // Windows' scaled ticks), and keep a precise gesture precise through its
      // larger events and inertia tail. Never calibrate ticks from tiny deltas.
      const hasNativeTicks = nativeDelta >= 120
        && (nativeDelta % 120 === 0 || nativeDelta % 180 === 0);
      const isPrecisePixelDelta = Math.abs(nativeDelta - Math.abs(event.deltaY) * 3) < 1;
      // A native notch can arrive before the previous precise gesture expires.
      // Its pixel distance includes the OS scroll-speed setting, so counting
      // those pixels as touchpad movement can turn one notch into many items.
      const hasIndependentNativeTicks = hasNativeTicks && !isPrecisePixelDelta;
      const hasFallbackTick = !nativeDelta && Number.isInteger(event.deltaY) && Math.abs(event.deltaY) >= 40;
      const isDiscreteWheel = event.deltaMode !== 0
        || hasIndependentNativeTicks
        || (now >= touchpadUntil && (hasNativeTicks || hasFallbackTick));
      if (now - lastInputTime > AGENT_WHEEL_GESTURE_GAP_MS
        || direction !== lastInputDirection) {
        touchpadDistance = 0;
      }
      lastInputTime = now;
      lastInputDirection = direction;
      let steps;
      if (isDiscreteWheel) {
        if (hasNativeTicks) {
          wheelTickDelta = nativeDelta === 120 || nativeDelta === 180
            ? nativeDelta : wheelTickDelta || nativeDelta;
        }
        steps = hasNativeTicks ? Math.max(1, Math.round(nativeDelta / wheelTickDelta)) : 1;
        touchpadDistance = 0;
        touchpadUntil = 0;
      } else {
        touchpadUntil = now + AGENT_WHEEL_GESTURE_GAP_MS;
        touchpadDistance += Math.abs(event.deltaY);
        steps = Math.floor(touchpadDistance / AGENT_WHEEL_TOUCHPAD_STEP_PX);
        touchpadDistance %= AGENT_WHEEL_TOUCHPAD_STEP_PX;
        if (!steps) return;
      }
      clearTimeout(agentWheelTimerRef.current);
      agentWheelScrollingRef.current = true;
      const currentTarget = agentWheelFrameRef.current === null || direction !== lastWheelDirection
        ? Math.round(track.scrollTop / AGENT_WHEEL_ROW_HEIGHT) * AGENT_WHEEL_ROW_HEIGHT
        : agentWheelTargetRef.current;
      const maxPosition = (agentsRef.current.length - 1) * AGENT_WHEEL_ROW_HEIGHT;
      agentWheelTargetRef.current = Math.max(0, Math.min(maxPosition,
        currentTarget + direction * steps * AGENT_WHEEL_ROW_HEIGHT));
      lastWheelDirection = direction;
      lastWheelTime = now;
      if (agentWheelFrameRef.current === null) {
        wheelPosition = track.scrollTop;
        previousFrameTime = lastWheelTime;
        agentWheelFrameRef.current = requestAnimationFrame(animateWheel);
      }
    };
    track.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      track.removeEventListener('wheel', handleWheel);
      cancelAnimationFrame(agentWheelFrameRef.current);
      agentWheelFrameRef.current = null;
      agentWheelTargetRef.current = null;
      agentWheelScrollingRef.current = false;
      const index = agentsRef.current.findIndex((agent) => agentKey(agent) === selectedAgentIdRef.current);
      if (index >= 0) {
        track.scrollTop = index * AGENT_WHEEL_ROW_HEIGHT;
        updateAgentWheelAppearance(track, index * AGENT_WHEEL_ROW_HEIGHT);
      }
    };
  }, [confirmCenteredAgent, isSubmitting]);

  const persistDraft = useCallback(() => {
    // Capture both values before either write. Store subscribers are notified
    // synchronously and can otherwise replace the refs between field writes,
    // making an attachment removal look like a no-op.
    const nextInput = String(inputValueRef.current || '');
    const nextAttachments = Array.isArray(pendingAttachmentsRef.current)
      ? [...pendingAttachmentsRef.current]
      : [];
    const currentInput = readComposerInputDraft(composerDraftStore, normalizedDraftKey);
    const currentAttachments = readComposerAttachmentDraft(composerDraftStore, normalizedDraftKey);
    if (currentInput !== nextInput) {
      writeComposerInputDraft(composerDraftStore, normalizedDraftKey, nextInput);
    } else {
      // An identical re-type must still count as a newer draft, or a send
      // in flight would clear it when the request completes.
      markComposerDraftMutation(composerDraftStore, normalizedDraftKey);
    }
    if (JSON.stringify(currentAttachments) !== JSON.stringify(nextAttachments)) {
      writeComposerAttachmentDraft(composerDraftStore, normalizedDraftKey, nextAttachments);
    } else {
      markComposerDraftMutation(composerDraftStore, normalizedDraftKey);
    }
    persistComposerDraftStore(composerDraftStore);
  }, [composerDraftStore, normalizedDraftKey]);

  const flushDraft = useCallback((event) => {
    // 提交中或已发送的窗口内，失焦 flush 不携带新信息：发送已快照过 payload，
    // 此时刷新会把未变的文本记一次 payload 变更，令发送后的清除被误跳过，
    // 已发送内容就以草稿的形式永远留在存储里。
    if (sendInFlightRef.current || sentDraftRef.current) return;
    const nextValue = event?.currentTarget?.value;
    if (typeof nextValue === 'string' && !event.currentTarget.readOnly) {
      inputValueRef.current = nextValue;
    }
    persistDraft();
  }, [persistDraft]);

  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      // Capture a controlled textarea value before a navigation unmount.
      mountedRef.current = false;
      if (sendInFlightRef.current || sentDraftRef.current) return;
      const textarea = textareaRef.current;
      if (textarea && !textarea.readOnly && typeof textarea.value === 'string') {
        inputValueRef.current = textarea.value;
      }
      persistDraft();
    };
  }, [persistDraft]);

  const persistAttachmentDraft = useCallback((attachments) => {
    writeComposerAttachmentDraft(composerDraftStore, normalizedDraftKey, attachments);
    persistComposerDraftStore(composerDraftStore);
  }, [composerDraftStore, normalizedDraftKey]);

  const clearDraftAfterSend = useCallback((expectedDraftState) => {
    // A newer composer may have written the same draft key while this send was
    // in flight. In that case only invalidate the old callbacks; never clear
    // the newer draft. The payload mutation counter ignores Agent-context
    // writes, so a roster refresh cannot block clearing a sent draft. The
    // caller always supplies `mutationRevision` for the payload it captured.
    if (
      readComposerDraftMutationRevision(revisionStore, normalizedDraftKey)
        !== expectedDraftState.mutationRevision
    ) return false;
    const inputChanged = (
      expectedDraftState.input !== undefined
      && (composerDraftStore
        ? readComposerInputDraft(composerDraftStore, normalizedDraftKey)
        : inputValueRef.current) !== expectedDraftState.input
    );
    const attachmentsChanged = (
      expectedDraftState.attachments !== undefined
      && JSON.stringify(composerDraftStore
        ? readComposerAttachmentDraft(composerDraftStore, normalizedDraftKey)
        : pendingAttachmentsRef.current)
        !== JSON.stringify(expectedDraftState.attachments)
    );
    const phoneSessionChanged = expectedDraftState.phoneUploadSession !== undefined
      && JSON.stringify(readComposerPhoneUploadSession(
        composerDraftStore,
        normalizedDraftKey,
      )) !== JSON.stringify(expectedDraftState.phoneUploadSession);
    // Content checks also guard custom stores that do not track the payload
    // mutation counter.
    if (inputChanged || attachmentsChanged || phoneSessionChanged) {
      return false;
    }

    // Invalidate callbacks from an older composer before removing the draft.
    invalidateComposerDraftRevision(revisionStore, normalizedDraftKey);
    sentDraftRef.current = true;
    inputValueRef.current = '';
    pendingAttachmentsRef.current = [];
    phoneUploadSessionRef.current = null;
    // Persist the visible fields before clearing auxiliary fields; each setter
    // notifies synchronously and could otherwise repopulate the refs.
    persistDraft();
    writeComposerPhoneUploadSession(composerDraftStore, normalizedDraftKey, null);
    writeComposerTaskContextDraft(composerDraftStore, normalizedDraftKey, null);
    persistComposerDraftStore(composerDraftStore);
    if (mountedRef.current) setPhoneUploadSession(null);
    return true;
  }, [composerDraftStore, normalizedDraftKey, persistDraft, revisionStore]);

  useEffect(() => {
    const syncDraftFromStore = () => {
      const nextInput = readComposerInputDraft(composerDraftStore, normalizedDraftKey);
      const nextAttachments = readComposerAttachmentDraft(composerDraftStore, normalizedDraftKey);
      const nextPhoneUploadSession = readComposerPhoneUploadSession(
        composerDraftStore,
        normalizedDraftKey,
      );
      if (phoneUploadSessionRef.current?.session_id !== nextPhoneUploadSession?.session_id) {
        phoneUploadFileKeysRef.current = new Set();
      }
      inputValueRef.current = nextInput;
      pendingAttachmentsRef.current = nextAttachments;
      phoneUploadSessionRef.current = nextPhoneUploadSession;
      setInput(nextInput);
      setPendingAttachments(nextAttachments);
      setPhoneUploadSession(nextPhoneUploadSession);
    };

    syncDraftFromStore();
    return subscribeComposerDraftStore(composerDraftStore, ({ key } = {}) => {
      if (key === normalizedDraftKey && mountedRef.current) syncDraftFromStore();
    });
  }, [composerDraftStore, normalizedDraftKey]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    initialAgentRef.current = initialAgent;
    const preferredKey = agentKey(initialAgent);
    if (!preferredKey) return;

    if (!agentsRef.current.some((agent) => agentKey(agent) === preferredKey)) {
      agentsRef.current = [initialAgent, ...agentsRef.current];
      setAgents(agentsRef.current);
    }
    selectedAgentIdRef.current = preferredKey;
    setSelectedAgentId(preferredKey);
    // Initial agent metadata can arrive after an upload has failed. Only an
    // explicit composer action should replace that upload's status.
  }, [initialAgent]);

  const replaceAttachments = useCallback((nextAttachments) => {
    const normalized = Array.isArray(nextAttachments) ? [...nextAttachments] : [];
    invalidateComposerDraftRevision(revisionStore, normalizedDraftKey);
    pendingAttachmentsRef.current = normalized;
    if (mountedRef.current) setPendingAttachments(normalized);
    persistDraft();
  }, [composerDraftStore, normalizedDraftKey, persistDraft, revisionStore]);

  const appendAttachments = useCallback((attachments, expectedRevision) => {
    if (!attachments?.length) return false;
    if (!isComposerDraftRevisionCurrent(revisionStore, normalizedDraftKey, expectedRevision)) {
      return false;
    }
    // The shared store outlives this view while navigating to SkillHub, so an
    // upload that finishes after unmount must still be added and persisted.
    const hasSharedAttachmentStore = Boolean(
      composerDraftStore
      && (
        typeof composerDraftStore.getAttachmentDraft === 'function'
        || typeof composerDraftStore.attachmentDrafts?.get === 'function'
      )
    );
    const currentAttachments = hasSharedAttachmentStore
      ? readComposerAttachmentDraft(composerDraftStore, normalizedDraftKey)
      : pendingAttachmentsRef.current;
    const nextAttachments = [...currentAttachments, ...attachments];
    pendingAttachmentsRef.current = nextAttachments;
    if (mountedRef.current) setPendingAttachments(nextAttachments);
    persistAttachmentDraft(nextAttachments);
    return true;
  }, [composerDraftStore, normalizedDraftKey, persistAttachmentDraft, revisionStore]);

  const loadAgents = useCallback(async () => {
    agentLoadRef.current?.abort();
    const controller = new AbortController();
    agentLoadRef.current = controller;
    const { signal } = controller;
    const isCurrent = () => !signal.aborted && mountedRef.current;
    const preferenceRequest = { signal, timeoutMs: AGENT_PREFERENCE_TIMEOUT_MS };
    setAgentsLoading(true);
    try {
      // History only decides the initial preference. Bound its latency so it
      // cannot hold an available roster and the send button indefinitely.
      const accountHistory = userId && !selectedAgentIdRef.current && api.getGroups
        ? readOptionalAgentPreference(api.getGroups(preferenceRequest)) : null;
      const [response, taskHistory] = await Promise.all([
        api.getAgents({ signal, timeoutMs: AGENT_ROSTER_TIMEOUT_MS }),
        accountHistory,
      ]);
      if (!isCurrent()) return;
      let nextAgents = Array.isArray(response?.agents) ? response.agents : [];
      // Older servers omit selection metadata. Their bot roster still knows
      // which owned assistants are cloud-hosted, so use those facts meanwhile.
      if (nextAgents.some((agent) => typeof agent.is_cloud !== 'boolean')) {
        const botsResponse = api.getMyBots ? await readOptionalAgentPreference(api.getMyBots(preferenceRequest)) : null;
        if (!isCurrent()) return;
        const botsByKey = new Map((botsResponse?.bots || []).map((bot) => [agentKey(bot), bot]));
        nextAgents = nextAgents.map((agent) => {
          const bot = botsByKey.get(agentKey(agent));
          if (!bot) return agent;
          return {
            ...agent,
            tenant_name: bot.tenant_name,
            added_at: agent.added_at || (agent.relation === 'owner' ? bot.created_at : undefined),
          };
        });
      }
      nextAgents = sortAgentsForNewTask(nextAgents);
      const lastTaskAgentId = readLastTaskAgent(userId, taskHistory?.groups);
      const lastCloudAgent = nextAgents.find((agent) => agentKey(agent) === lastTaskAgentId
        && isRemoteTaskAgent(agent));
      const preferredAgent = initialAgentRef.current;
      const preferredKey = agentKey(preferredAgent);
      if (preferredKey && !nextAgents.some((agent) => agentKey(agent) === preferredKey)) {
        nextAgents = [preferredAgent, ...nextAgents];
      }
      rosterLoadedRef.current = true;
      agentsRef.current = nextAgents;
      setAgents(nextAgents);
      setAgentsError(null);
      // A successful roster read does not prove upload authentication recovered.
      setSelectedAgentId((current) => {
        const currentKey = String(current || '');
        const currentExists = nextAgents.some((agent) => agentKey(agent) === currentKey);
        const preferredExists = nextAgents.some((agent) => agentKey(agent) === preferredKey);
        const nextKey = currentExists
          ? currentKey
          : (preferredExists ? preferredKey : agentKey(lastCloudAgent || nextAgents[0]));
        selectedAgentIdRef.current = nextKey;
        return nextKey;
      });
    } catch (error) {
      if (!isCurrent()) return;
      const authFailure = isAuthenticationError(error);
      const accessDenied = Number(error?.status) === 403;
      const retryable = !authFailure && !accessDenied;
      const keepRoster = retryable && rosterLoadedRef.current && agentsRef.current.length > 0;
      if (!keepRoster) {
        rosterLoadedRef.current = false;
        agentsRef.current = [];
        setAgents([]);
        selectedAgentIdRef.current = '';
        setSelectedAgentId('');
      }
      setAgentsError({
        message: authFailure ? AUTHENTICATION_MESSAGE : keepRoster
          ? '助手列表暂时无法刷新，仍可使用已加载的助手。'
          : error?.message || '助手列表加载失败，请稍后重试。',
        retryable,
      });
    } finally {
      if (isCurrent()) setAgentsLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    void loadAgents();
    window.addEventListener('cc:data-changed', loadAgents);
    return () => {
      agentLoadRef.current?.abort();
      window.removeEventListener('cc:data-changed', loadAgents);
    };
  }, [loadAgents]);

  const selectedAgent = useMemo(
    () => agents.find((agent) => agentKey(agent) === String(selectedAgentId || '')) || null,
    [agents, selectedAgentId],
  );
  const hasDraftPayload = Boolean(
    input.trim()
    || pendingAttachments.length > 0
    || phoneUploadSession?.session_id,
  );

  useEffect(() => {
    // A successful send ends this draft. Do not let an Agent roster refresh
    // re-persist context-only state; resume context persistence when the user
    // starts a new draft in the still-mounted composer.
    if (sentDraftRef.current && !hasDraftPayload) return;
    if (hasDraftPayload) sentDraftRef.current = false;
    onSelectedAgentChange?.(selectedAgent);
  }, [hasDraftPayload, onSelectedAgentChange, selectedAgent]);

  const selectedAgentName = selectedAgent
    ? taskAgentName(selectedAgent)
    : (agentsLoading ? '正在加载 Agent' : '选择 Agent');

  const syncPhoneUploads = useCallback(async ({ final = false } = {}) => {
    const sessionId = phoneUploadSessionRef.current?.session_id;
    if (!sessionId) return [];
    if (sendInFlightRef.current && !final) return [];

    if (final && phoneUploadSyncRef.current) {
      const inFlightOperation = phoneUploadSyncRef.current;
      try {
        await inFlightOperation;
      } catch {
        // A dedicated final read below gets one more chance to collect the latest files.
      }
      if (phoneUploadSyncRef.current === inFlightOperation) phoneUploadSyncRef.current = null;
    }

    let operation = phoneUploadSyncRef.current;
    if (!operation) {
      const draftRevision = readComposerDraftRevision(revisionStore, normalizedDraftKey);
      operation = (async () => {
        const data = await api.getMobileUploadSession(sessionId);
        if (phoneUploadSessionRef.current?.session_id !== sessionId) return [];
        if (!isComposerDraftRevisionCurrent(revisionStore, normalizedDraftKey, draftRevision)) return [];

        // Keep the shared draft up to date even if navigation unmounted this
        // view while the polling request was in flight.
        const nextAttachments = [];
        const ignoredFileKeys = new Set(
          readComposerPhoneUploadIgnoredFileKeys(composerDraftStore, normalizedDraftKey),
        );
        const existingAttachmentKeys = new Set(
          readComposerAttachmentDraft(composerDraftStore, normalizedDraftKey)
            .map(attachmentFileKey)
            .filter(Boolean),
        );
        for (const file of Array.isArray(data?.files) ? data.files : []) {
          const fileKey = file.file_key || file.url || file.name;
          if (
            !fileKey
            || ignoredFileKeys.has(fileKey)
            || phoneUploadFileKeysRef.current.has(fileKey)
            || existingAttachmentKeys.has(fileKey)
          ) continue;
          phoneUploadFileKeysRef.current.add(fileKey);
          existingAttachmentKeys.add(fileKey);
          nextAttachments.push(attachmentFromUpload(file));
        }

        if (nextAttachments.length > 0) {
          const appended = appendAttachments(nextAttachments, draftRevision);
          if (appended && mountedRef.current) {
            setAttachmentStatus({
              tone: 'success',
              source: 'attachment',
              message: `手机已上传 ${pendingAttachmentsRef.current.length} 个附件，发送后会加入新任务。`,
            });
          }
          if (!appended) return [];
        }
        if (mountedRef.current) setPhoneUploadError('');
        return nextAttachments;
      })();
      phoneUploadSyncRef.current = operation;
    }

    try {
      return await operation;
    } catch (error) {
      if (mountedRef.current) {
        const message = error?.message || '读取手机上传结果失败';
        setPhoneUploadError(message);
        if (
          /session not found|not found|expired/i.test(message)
          && phoneUploadSessionRef.current?.session_id === sessionId
        ) {
          phoneUploadSessionRef.current = null;
          writeComposerPhoneUploadSession(composerDraftStore, normalizedDraftKey, null);
          persistComposerDraftStore(composerDraftStore);
          setPhoneUploadSession(null);
        }
      }
      if (final) throw error;
      return [];
    } finally {
      if (phoneUploadSyncRef.current === operation) phoneUploadSyncRef.current = null;
    }
  }, [appendAttachments, composerDraftStore, normalizedDraftKey, revisionStore]);

  useEffect(() => {
    if (!phoneUploadSession?.session_id) return undefined;
    syncPhoneUploads();
    const timer = window.setInterval(() => {
      syncPhoneUploads();
    }, PHONE_UPLOAD_POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [phoneUploadSession?.session_id, syncPhoneUploads]);

  useEffect(() => {
    if (!phoneUploadDialogOpen) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') setPhoneUploadDialogOpen(false);
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [phoneUploadDialogOpen]);

  const uploadAttachmentFiles = useCallback(async (files, requestedType, expectedRevision) => {
    const fileList = Array.from(files || []).filter(Boolean).slice(0, MAX_DROPPED_FILES);
    if (fileList.length === 0 || isUploadingAttachment || sendInFlightRef.current) return;

    const uploadRevision = expectedRevision ?? readComposerDraftRevision(
      revisionStore,
      normalizedDraftKey,
    );
    if (!isComposerDraftRevisionCurrent(revisionStore, normalizedDraftKey, uploadRevision)) return;

    setIsUploadingAttachment(true);
    let uploadedCount = 0;
    let failedCount = 0;
    try {
      for (const file of fileList) {
        if (!isComposerDraftRevisionCurrent(
          revisionStore,
          normalizedDraftKey,
          uploadRevision,
        )) return;
        const type = inferAttachmentType(file, requestedType);
        const validationError = validateAttachmentBeforeUpload(file, type);
        if (validationError) {
          if (mountedRef.current) setAttachmentStatus({ tone: 'error', message: validationError });
          failedCount += 1;
          continue;
        }

        if (mountedRef.current) {
          setAttachmentStatus({ tone: 'info', message: `正在上传 ${file.name || '附件'}...` });
        }
        try {
          const data = await api.uploadFile(file, type);
          if (!isComposerDraftRevisionCurrent(
            revisionStore,
            normalizedDraftKey,
            uploadRevision,
          )) return;
          if (appendAttachments([attachmentFromUpload(data, type, file.type)], uploadRevision)) {
            uploadedCount += 1;
          }
        } catch (error) {
          if (!isComposerDraftRevisionCurrent(
            revisionStore,
            normalizedDraftKey,
            uploadRevision,
          )) return;
          const authenticationFailed = isAuthenticationError(error);
          if (mountedRef.current) setAttachmentStatus({
            tone: 'error',
            kind: authenticationFailed ? 'authentication' : undefined,
            message: formatUploadError(error),
          });
          // Further files require the same session. Keep successful attachments
          // and stop here so a batch summary cannot replace the login guidance.
          if (authenticationFailed) return;
          failedCount += 1;
        }
      }

      if (!mountedRef.current) return;
      if (failedCount > 0 && fileList.length > 1) {
        setAttachmentStatus({
          tone: 'error',
          message: uploadedCount > 0
            ? `本次已添加 ${uploadedCount} 个附件，另有 ${failedCount} 个上传失败。`
            : `${failedCount} 个附件上传失败，请检查格式、大小或网络后重试。`,
        });
      } else if (uploadedCount > 0) {
        setAttachmentStatus({
          tone: 'success',
          source: 'attachment',
          message: `本次已添加 ${uploadedCount} 个附件，发送后会加入新任务。`,
        });
      }
      if (uploadedCount > 0) window.setTimeout(() => textareaRef.current?.focus(), 0);
    } finally {
      if (mountedRef.current) setIsUploadingAttachment(false);
    }
  }, [appendAttachments, composerDraftStore, isUploadingAttachment, normalizedDraftKey, revisionStore]);

  const handleFileInput = useCallback(async (event, type) => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    await uploadAttachmentFiles(files, type);
  }, [uploadAttachmentFiles]);

  const openAttachmentPicker = useCallback((inputRef) => {
    if (isUploadingAttachment || isSubmitting) return;
    setAttachmentStatus(null);
    if (inputRef.current) {
      inputRef.current.value = '';
      inputRef.current.click();
    }
  }, [isSubmitting, isUploadingAttachment]);

  const openPhoneUploadDialog = useCallback(async () => {
    if (isSubmitting) return;
    setAttachmentMenuOpen(false);
    setPhoneUploadDialogOpen(true);
    setPhoneUploadError('');

    if (phoneUploadSessionRef.current?.session_id) return;
    const draftRevision = readComposerDraftRevision(revisionStore, normalizedDraftKey);
    try {
      const session = await api.createMobileUploadSession('');
      if (!isComposerDraftRevisionCurrent(
        revisionStore,
        normalizedDraftKey,
        draftRevision,
      )) return;
      phoneUploadFileKeysRef.current = new Set();
      phoneUploadSessionRef.current = session;
      writeComposerPhoneUploadSession(composerDraftStore, normalizedDraftKey, session);
      persistComposerDraftStore(composerDraftStore);
      if (mountedRef.current) setPhoneUploadSession(session);
    } catch (error) {
      if (mountedRef.current) setPhoneUploadError(error?.message || '手机上传入口创建失败');
    }
  }, [composerDraftStore, isSubmitting, normalizedDraftKey, revisionStore]);

  const handleInputChange = useCallback((event) => {
    const value = event.target.value;
    setPromptIndex(value.trimStart().startsWith('/') ? 0 : -1);
    inputValueRef.current = value;
    setInput(value);
    persistDraft();
  }, [persistDraft]);

  const handleVoiceFinal = useCallback((transcript, insertion) => {
    const textarea = textareaRef.current;
    const result = insertTranscriptAtSelection(transcript, insertion, textarea, inputValueRef.current);
    if (!result) return;
    inputValueRef.current = result.value;
    setInput(result.value);
    persistDraft();
    window.setTimeout(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(result.caret, result.caret);
    }, 0);
  }, [persistDraft]);

  const handlePaste = useCallback(async (event) => {
    const files = collectClipboardFiles(event.clipboardData);
    if (files.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    await uploadAttachmentFiles(files);
  }, [uploadAttachmentFiles]);

  const handleDragEnter = useCallback((event) => {
    if (!hasFileDrag(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current += 1;
    setIsDragActive(true);
  }, []);

  const handleDragOver = useCallback((event) => {
    if (!hasFileDrag(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'copy';
    setIsDragActive(true);
  }, []);

  const handleDragLeave = useCallback((event) => {
    if (!hasFileDrag(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDragActive(false);
  }, []);

  const handleDrop = useCallback(async (event) => {
    if (!hasFileDrag(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = 0;
    setIsDragActive(false);

    if (isUploadingAttachment || isSubmitting) return;
    const dropRevision = readComposerDraftRevision(revisionStore, normalizedDraftKey);
    const files = await collectDroppedFiles(event.dataTransfer);
    if (!isComposerDraftRevisionCurrent(revisionStore, normalizedDraftKey, dropRevision)) return;
    if (files.length === 0) {
      setAttachmentStatus({ tone: 'error', message: '这次拖入没有识别到可上传的文件。' });
      return;
    }
    await uploadAttachmentFiles(files, undefined, dropRevision);
  }, [composerDraftStore, isSubmitting, isUploadingAttachment, normalizedDraftKey, revisionStore, uploadAttachmentFiles]);

  const handleSend = useCallback(async () => {
    if (sendInFlightRef.current || isUploadingAttachment) return;

    const agent = agentWheelScrollingRef.current ? confirmCenteredAgent() : agentsRef.current.find(
      (candidate) => agentKey(candidate) === String(selectedAgentIdRef.current || ''),
    );
    if (!agent) {
      setAttachmentStatus({ tone: 'error', message: '请先选择一个 Agent。' });
      agentScrollRef.current?.querySelector('[role="radio"]')?.focus();
      return;
    }
    if (
      !inputValueRef.current.trim()
      && pendingAttachmentsRef.current.length === 0
      && !phoneUploadSessionRef.current?.session_id
      && !readComposerPhoneUploadSession(composerDraftStore, normalizedDraftKey)?.session_id
    ) return;
    if (typeof onResolveAgentTopic !== 'function' || typeof onActivateTopic !== 'function') {
      setAttachmentStatus({ tone: 'error', message: '暂时无法创建任务，请稍后重试。' });
      return;
    }

    const transition = onAcquireTaskTransition?.();
    if (onAcquireTaskTransition && !transition) {
      setAttachmentStatus({ tone: 'info', message: '正在创建任务，请稍候再发送。' });
      return;
    }
    sendInFlightRef.current = true;
    setIsSubmitting(true);
    setAttachmentMenuOpen(false);
    setAttachmentStatus({ tone: 'info', message: '正在创建任务并发送...' });

    let messageSent = false;
    let taskCreated = false;
    let resolvedTopic = null;
    try {
      await syncPhoneUploads({ final: true });
      if (!mountedRef.current || (transition && !transition.isCurrent())) return;

      const text = inputValueRef.current.trim();
      const attachments = [...pendingAttachmentsRef.current];
      if (!text && attachments.length === 0) return;
      const sentDraftInput = String(inputValueRef.current || '');
      const sentDraftPhoneUploadSession = readComposerPhoneUploadSession(
        composerDraftStore,
        normalizedDraftKey,
      );

      // Stop callbacks that belonged to the draft before this send. Phone
      // polling above is intentionally allowed to finish so its files can be
      // included in this message.
      invalidateComposerDraftRevision(revisionStore, normalizedDraftKey);
      const sentDraftMutationRevision = readComposerDraftMutationRevision(
        revisionStore,
        normalizedDraftKey,
      );
      const contentBlocks = buildAtomicContentBlocks(text, attachments);
      const displayContent = text || summarizeAttachments(attachments);
      const payload = {
        type: 'text',
        content: displayContent,
        ...(attachments.length ? { content_blocks: contentBlocks } : {}),
      };
      const context = readComposerTaskContextDraft(composerDraftStore, normalizedDraftKey);
      const signature = JSON.stringify([userId, normalizedDraftKey, agentKey(agent),
        context?.projectId, context?.deviceId, payload]);
      const checkpoint = firstSendStorageKey(userId, normalizedDraftKey);
      let pending = pendingFirstSend.current;
      if (!pending && checkpoint) {
        try { pending = JSON.parse(readStorageValue(checkpoint, 'sessionStorage')); } catch { /* optional */ }
      }
      const retry = pending?.signature === signature && pending.clientId && pending.topic?.topicId;
      resolvedTopic = retry ? pending.topic : await onResolveAgentTopic(agent, { text, attachments });
      const topicId = resolveTopicId(resolvedTopic);
      if (!topicId) throw new Error('任务创建失败，请稍后重试。');
      taskCreated = true;
      if (!mountedRef.current || (transition && !transition.isCurrent())) {
        if (!retry) await rollbackCreatedTask(resolvedTopic);
        return;
      }

      // After the POST begins, a lost response is not proof that the task is empty.
      // Reconcile against history, then use the server's idempotency key if needed.
      const clientId = retry ? pending.clientId : (globalThis.crypto?.randomUUID?.()
        || `first-${Date.now()}-${Math.random().toString(36).slice(2)}`);
      const attempt = { signature, clientId, topic: resolvedTopic };
      pendingFirstSend.current = attempt;
      if (checkpoint) writeStorageValue(checkpoint, JSON.stringify(attempt), 'sessionStorage');
      resolvedTopic.beginSend?.();
      let sent;
      if (retry && api.getMessages) {
        const history = await api.getMessages(topicId, 50, 0, false, 0, { timeoutMs: 5000 }).catch(() => null);
        sent = history?.messages?.find(message => (message.client_msg_id || message.metadata?.client_msg_id) === clientId
          && (!message.from_uid || String(message.from_uid) === String(userId)));
        if (!mountedRef.current || (transition && !transition.isCurrent())) return;
      }
      sent ||= await api.sendMessage(topicId, { ...payload, client_msg_id: clientId, metadata: { client_msg_id: clientId } });
      messageSent = true;
      pendingFirstSend.current = null;
      if (checkpoint && readStorageValue(checkpoint, 'sessionStorage') === JSON.stringify(attempt)) {
        removeStorageValue(checkpoint, 'sessionStorage');
      }
      rememberLastTaskAgent(userId, agent);
      // The shared store must be cleared even when navigation already
      // unmounted this view while the request was in flight.
      const draftCleared = clearDraftAfterSend({
        mutationRevision: sentDraftMutationRevision,
        input: sentDraftInput,
        attachments,
        phoneUploadSession: sentDraftPhoneUploadSession,
      });
      if (!mountedRef.current || (transition && !transition.isCurrent())) return;
      if (draftCleared) {
        setInput('');
        setPendingAttachments([]);
        setPhoneUploadSession(null);
        setPhoneUploadDialogOpen(false);
        setAttachmentStatus(null);
      }

      await onActivateTopic(resolvedTopic, { agentUid: agent.uid || agent.id, messageId: sent?.seq_id || sent?.id,
        ...(tide && ownedTaskAgent(agent) && taskModelEnabled(userId) ? { titleSource: [text, ...attachments.map(file => file.name)].filter(Boolean).join(' ') } : {}) });
      window.dispatchEvent(new Event('cc:data-changed'));
    } catch (error) {
      if (taskCreated && !messageSent) window.dispatchEvent(new Event('cc:data-changed'));
      if (!mountedRef.current) return;
      setAttachmentStatus({
        tone: 'error',
        message: messageSent
          ? '消息已发送，但暂时无法打开新任务。请从任务列表中重新进入。'
          : taskCreated
            ? '任务已保留，发送结果还没确认。再次发送会先核对原消息。'
            : (error?.message || '暂时无法创建任务，请稍后重试。'),
      });
    } finally {
      transition?.release();
      sendInFlightRef.current = false;
      if (mountedRef.current) setIsSubmitting(false);
    }
  }, [tide, clearDraftAfterSend, composerDraftStore, normalizedDraftKey, revisionStore, confirmCenteredAgent, isUploadingAttachment, onAcquireTaskTransition, onActivateTopic, onResolveAgentTopic, syncPhoneUploads, userId]);

  const insertPrompt = text => {
    handleInputChange({ target: { value: text } });
    setPromptIndex(-1);
    textareaRef.current?.focus();
  };
  const handleKeyDown = (event) => {
    const nativeEvent = event.nativeEvent || event;
    if (
      nativeEvent.isComposing
      || event.isComposing
      || event.keyCode === 229
      || nativeEvent.keyCode === 229
    ) return;
    if (matches.length && !event.shiftKey) {
      if (['Enter', 'Tab', 'Escape', 'ArrowDown', 'ArrowUp'].includes(event.key)) {
        event.preventDefault();
        if (event.key === 'Escape') setPromptIndex(-1);
        else if (event.key === 'Enter' || event.key === 'Tab') insertPrompt(matches[promptIndex]?.text || matches[0].text);
        else setPromptIndex((promptIndex + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length);
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      handleSend();
    }
  };

  const attachmentMenu = (
    <div className={`v3-attachment-menu${attachmentMenuOpen ? ' is-open' : ''}`} aria-hidden={!attachmentMenuOpen}>
      <button type="button" onClick={() => { setAttachmentMenuOpen(false); openAttachmentPicker(imageInputRef); }}>
        <Image size={16} /><span>上传图片</span>
      </button>
      <button type="button" onClick={() => { setAttachmentMenuOpen(false); openAttachmentPicker(fileInputRef); }}>
        <FileText size={16} /><span>上传文件</span>
      </button>
      {!isSubmitting && !isUploadingAttachment && <WorkbenchAttachmentButton
        key={JSON.stringify(['workbench', userId, normalizedDraftKey])}
        userId={userId} draftKey={normalizedDraftKey} draftStore={revisionStore}
        attachments={pendingAttachments} returnFocusRef={textareaRef}
        onOpen={() => { setAttachmentMenuOpen(false); setPromptIndex(-1); }}
        onAdd={(items, revision) => {
          if (sendInFlightRef.current || !appendAttachments(items, revision)) return false;
          setAttachmentStatus(null);
          return true;
        }}
      />}
      {!tide && (
      <button type="button" aria-label="手机扫码上传" data-tooltip="手机扫码上传" onClick={openPhoneUploadDialog}>
        <Smartphone size={16} /><span>手机扫码上传</span>
      </button>
      )}
      {userId && <SavedPromptButton key={userId} prompts={savedPrompts} draft={input} returnFocusRef={textareaRef}
        onOpen={() => { setAttachmentMenuOpen(false); setPromptIndex(-1); }} onInsert={insertPrompt} />}
    </div>
  );

  const selectedAgentIndex = agents.findIndex((agent) => agentKey(agent) === String(selectedAgentId || ''));
  const showAgentWheel = agents.length > 0 || (agentsLoading && !agentsError);
  const agentSelector = !tide && (
    <section
      className="cc-new-task-agent-selector"
      aria-label="选择任务助手"
      style={{ '--cc-agent-wheel-row-height': `${AGENT_WHEEL_ROW_HEIGHT}px` }}
    >
      <div className="cc-new-task-agent-wheel" data-busy={isSubmitting || undefined}>
        {showAgentWheel && <div className="cc-new-task-agent-wheel-focus" aria-hidden="true" />}
      <div
        ref={agentScrollRef}
        className="cc-new-task-agent-scroll"
        role={agents.length > 0 ? 'radiogroup' : undefined}
        aria-label={agents.length > 0 ? '任务助手' : undefined}
        aria-busy={agentsLoading}
        onScroll={(event) => {
          if (isSubmitting || agents.length === 0 || agentWheelFrameRef.current !== null) return;
          updateAgentWheelAppearance(event.currentTarget, event.currentTarget.scrollTop);
          const selectedIndex = agents.findIndex(agent => agentKey(agent) === selectedAgentIdRef.current);
          if (Math.abs(event.currentTarget.scrollTop - selectedIndex * AGENT_WHEEL_ROW_HEIGHT) <= 1) return;
          agentWheelScrollingRef.current = true;
          clearTimeout(agentWheelTimerRef.current);
          agentWheelTimerRef.current = setTimeout(confirmCenteredAgent, 150);
        }}
        onKeyDown={(event) => {
          if (isSubmitting || agents.length === 0) return;
          const current = agentWheelScrollingRef.current
            ? Math.round(event.currentTarget.scrollTop / AGENT_WHEEL_ROW_HEIGHT) : selectedAgentIndex;
          let next = current;
          if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (current + 1) % agents.length;
          else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (current - 1 + agents.length) % agents.length;
          else if (event.key === 'Home') next = 0;
          else if (event.key === 'End') next = agents.length - 1;
          else return;
          event.preventDefault();
          selectAgent(agents[next]);
          event.currentTarget.querySelectorAll('[role="radio"]')[next]?.focus();
        }}
      >
      {agents.length === 0 && agentsLoading && !agentsError && (
        <div className="cc-new-task-agent-scroll-empty" role="status">
          正在加载助手…
        </div>
      )}
      {agents.length === 0 && !agentsLoading && !agentsError && (
        <button type="button" className="cc-recovery-button cc-new-task-agent-empty-action"
          onClick={() => window.dispatchEvent(new Event('cc:open-add-assistant'))}>
          <Plus size={14} aria-hidden="true" />添加助手
        </button>
      )}
      {agents.map((agent, index) => {
        const key = agentKey(agent);
        const name = taskAgentName(agent);
        const selected = key === String(selectedAgentId || '');
        return (
          <button
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={name}
            aria-haspopup={selected ? 'dialog' : undefined}
            style={agentWheelAppearance(index - selectedAgentIndex)}
            title={name}
            tabIndex={selected ? 0 : -1}
            disabled={isSubmitting}
            className={`cc-new-task-agent-option${selected ? ' is-selected' : ''}`}
            key={key}
            onClick={(event) => {
              const openDetails = key === selectedAgentIdRef.current && !agentWheelScrollingRef.current;
              selectAgent(agent);
              if (!openDetails) return;
              if (agent.relation === 'friend' && !agent.is_owner) {
                profileTriggerRef.current = event.currentTarget;
                setProfileAgent(agent);
                return;
              }
              window.dispatchEvent(new CustomEvent('cc:open-agent-manager', {
                detail: { agentId: key },
              }));
            }}
          >
            <span className="cc-new-task-agent-option-name">{name}</span>
          </button>
        );
      })}
      </div>
      </div>
    </section>
  );

  const uploadAuthenticationFailed = attachmentStatus?.kind === 'authentication';
  const composerErrorNotice = uploadAuthenticationFailed
    ? UPLOAD_AUTHENTICATION_MESSAGE
    : agentsError?.message;
  const notices = (
    <>
      {composerErrorNotice && (
        <div className="v3-live-input-status v3-live-input-status-error v3-composer-agent-error" role="status">
          <CircleAlert size={14} aria-hidden="true" />
          <span>{composerErrorNotice}</span>
          {!uploadAuthenticationFailed && agentsError?.retryable && (
            <button type="button" className="cc-recovery-button cc-composer-agent-retry"
              aria-disabled={agentsLoading || undefined}
              aria-busy={agentsLoading || undefined}
              onClick={() => { if (!agentsLoading) void loadAgents(); }}>
              {agentsLoading ? '重试中' : '重试'}
            </button>
          )}
        </div>
      )}
      {!uploadAuthenticationFailed && (attachmentStatus?.message || isUploadingAttachment || pendingAttachments.length > 0) && (
        <div
          className={!isUploadingAttachment && pendingAttachments.length > 0
            && (!attachmentStatus?.message || (attachmentStatus.tone === 'success' && attachmentStatus.source === 'attachment'))
            ? 'oc-visually-hidden'
            : `v3-live-input-status v3-attachment-notice v3-live-input-status-${attachmentStatus?.tone || 'info'}`}
          role="status"
        >
          <span>
            {attachmentStatus?.tone === 'error'
              ? attachmentStatus.message
              : isUploadingAttachment
                ? (attachmentStatus?.message || '正在上传附件...')
                : attachmentStatus?.message
                  || (pendingAttachments.length > 0
                    ? `${pendingAttachments.length} 个附件待发送${pendingAttachments.length === 1 ? `：${pendingAttachments[0].name}` : ''}`
                    : '')}
          </span>
        </div>
      )}
    </>
  );

  const phoneUploadOverlay = phoneUploadDialogOpen ? (
    <div
      className="v3-phone-upload-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="手机扫码上传"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) setPhoneUploadDialogOpen(false);
      }}
    >
      <div className="v3-phone-upload-modal">
        <div className="v3-phone-upload-header">
          <div>
            <div className="v3-phone-upload-title">手机扫码上传</div>
            <div className="v3-phone-upload-subtitle">上传到当前草稿，发送后会加入新任务。</div>
          </div>
          <button className="v3-tool" type="button" aria-label="关闭手机上传" onClick={() => setPhoneUploadDialogOpen(false)}>
            <X size={16} strokeWidth={2} />
          </button>
        </div>
        <div className="v3-phone-upload-body">
          {phoneUploadError ? (
            <div className="v3-phone-upload-error">{phoneUploadError}</div>
          ) : resolvePhoneUploadLink(phoneUploadSession?.upload_url) ? (
            <>
              <QRCode value={resolvePhoneUploadLink(phoneUploadSession.upload_url)} size={180} />
              <div className="v3-phone-upload-link">{resolvePhoneUploadLink(phoneUploadSession.upload_url)}</div>
            </>
          ) : (
            <div className="v3-phone-upload-loading">正在创建上传入口...</div>
          )}
        </div>
      </div>
    </div>
  ) : null;

  return (
    <>
      {profileAgent && createPortal(
        <AgentProfileView agent={profileAgent} returnFocusRef={profileTriggerRef}
          onClose={() => setProfileAgent(null)} onBack={() => setProfileAgent(null)} />,
        document.body,
      )}
      {heading ? (
        <div className="cc-empty-task-heading">
          <div className="cc-empty-task-heading-content">
            {heading}
            {agentSelector}
          </div>
        </div>
      ) : agentSelector}
      <ChatComposer
        className={className}
        textareaRef={textareaRef}
        value={input}
        placeholder={placeholder}
        disabled={isSubmitting}
        onChange={handleInputChange}
        textareaProps={{ onBlur: flushDraft }}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        onVoiceFinal={handleVoiceFinal}
        voiceInputAvailable={voiceInputAvailable}
        createVoiceSession={createVoiceSession}
        voiceInputDisabled={isSubmitting || isUploadingAttachment}
        voiceSessionKey={`new-task:${selectedAgentId || ''}`}
        attachmentOpen={attachmentMenuOpen}
        attachmentDisabled={isUploadingAttachment || isSubmitting}
        onAttachmentToggle={() => {
          setAttachmentMenuOpen((open) => !open);
        }}
        attachmentMenu={attachmentMenu}
        agentName={selectedAgentName}
        agentDisabled={isSubmitting}
        agentPickerVisible={false}
        onSend={handleSend}
        sendDisabled={
          isSubmitting
          || isUploadingAttachment
          || !selectedAgent
          || (!input.trim() && pendingAttachments.length === 0)
        }
        onCloseMenus={() => {
          setAttachmentMenuOpen(false);
        }}
        attachments={pendingAttachments}
        attachmentRemovalDisabled={isSubmitting}
        onRemoveAttachment={(index) => {
          const current = pendingAttachmentsRef.current;
          markComposerPhoneUploadIgnoredFileKey(
            composerDraftStore,
            normalizedDraftKey,
            attachmentFileKey(current[index]),
          );
          replaceAttachments(current.filter((_, attachmentIndex) => attachmentIndex !== index));
          setAttachmentStatus(null);
        }}
        notices={notices}
        modelInfo={modelInfo}
        overlay={<>{phoneUploadOverlay}
          {matches.length > 0 && <CommandPalette commands={matches} activeIndex={promptIndex}
            onHighlight={setPromptIndex} onSelect={row => insertPrompt(row.text)} />}
        </>}
        boxOverlay={isDragActive ? (
          <div className="v3-drop-overlay" aria-hidden="true">
            <div className="v3-drop-title">拖放图片或文件到这里</div>
            <div className="v3-drop-subtitle">松开后添加到输入栏，确认后再发送。</div>
          </div>
        ) : null}
        rootProps={{
          'aria-label': '新任务输入栏',
          onDragEnter: handleDragEnter,
          onDragOver: handleDragOver,
          onDragLeave: handleDragLeave,
          onDrop: handleDrop,
        }}
      />
      <input
        ref={imageInputRef}
        type="file"
        accept={IMAGE_UPLOAD_ACCEPT}
        multiple
        style={{ display: 'none' }}
        onChange={(event) => handleFileInput(event, 'image')}
      />
      <input
        ref={fileInputRef}
        type="file"
        multiple
        style={{ display: 'none' }}
        onChange={(event) => handleFileInput(event, 'file')}
      />
    </>
  );
}

function agentKey(agent) {
  return String(agent?.uid || agent?.id || '');
}

function resolveTopicId(topic) {
  return topic?.topicId || topic?.topic_id || topic?.topic || topic?.agent?.topic_id || '';
}

async function rollbackCreatedTask(topic) {
  if (typeof topic?.rollback === 'function') return topic.rollback();
  const groupId = topic?.groupId || topic?.group_id || topic?.group?.id;
  if (!groupId || typeof api.disbandGroup !== 'function') return false;
  try {
    await api.disbandGroup(groupId);
    return true;
  } catch {
    return false;
  }
}

function resolvePhoneUploadLink(uploadUrl) {
  if (!uploadUrl) return '';
  if (/^https?:\/\//i.test(uploadUrl)) return uploadUrl;
  const path = uploadUrl.startsWith('/') ? uploadUrl : `/${uploadUrl}`;
  return `${window.location.origin}${path}`;
}

function attachmentFromUpload(file, requestedType, fallbackMimeType = '') {
  const type = requestedType || (file?.type === 'image' ? 'image' : 'file');
  const payload = {
    file_key: file?.file_key,
    url: file?.url,
    name: file?.name,
    size: file?.size,
    mime_type: file?.mime_type || fallbackMimeType || '',
  };
  if (type === 'image') payload.thumbnail = file?.url;
  return {
    type,
    name: file?.name,
    size: file?.size,
    content: { type, payload },
  };
}

function attachmentFileKey(attachment) {
  return attachment?.content?.payload?.file_key
    || attachment?.content?.payload?.url
    || attachment?.file_key
    || attachment?.url
    || attachment?.name
    || '';
}

function validateAttachmentBeforeUpload(file, type) {
  if (!file) return '未找到可上传的文件。';
  if (file.size > MAX_ATTACHMENT_SIZE) {
    return `文件过大：${(file.size / 1024 / 1024).toFixed(1)}MB。当前最多支持 ${MAX_ATTACHMENT_SIZE_MB}MB。`;
  }
  return type === 'image' ? validateImageUpload(file) : '';
}

function formatUploadError(error) {
  if (isAuthenticationError(error)) return UPLOAD_AUTHENTICATION_MESSAGE;
  return formatUploadErrorMessage(error);
}

function buildAtomicContentBlocks(text, attachments) {
  const blocks = [];
  if (text) blocks.push({ type: 'text', text });
  for (const attachment of attachments || []) {
    const payload = attachment?.content?.payload;
    if (!payload) continue;
    blocks.push({ type: attachment.type === 'image' ? 'image' : 'file', payload });
  }
  return blocks;
}

function summarizeAttachments(attachments) {
  const list = attachments || [];
  if (list.length === 0) return '';
  if (list.length === 1) {
    const attachment = list[0];
    return `[${attachment.type === 'image' ? '图片' : '文件'}] ${attachment.name || 'attachment'}`;
  }
  return `[附件] ${list.map((attachment) => attachment.name || 'attachment').join(', ')}`;
}

function hasFileDrag(dataTransfer) {
  return Array.from(dataTransfer?.types || []).includes('Files');
}

function collectClipboardFiles(clipboardData) {
  const files = [];
  for (const item of Array.from(clipboardData?.items || [])) {
    if (files.length >= MAX_DROPPED_FILES) break;
    if (item.kind === 'file' && typeof item.getAsFile === 'function') {
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  }
  if (files.length === 0) {
    files.push(...Array.from(clipboardData?.files || []).slice(0, MAX_DROPPED_FILES));
  }
  return files;
}

async function collectDroppedFiles(dataTransfer) {
  const files = [];
  const addFiles = (items) => {
    for (const file of items) {
      if (file && files.length < MAX_DROPPED_FILES) files.push(file);
    }
  };

  for (const item of Array.from(dataTransfer?.items || [])) {
    if (files.length >= MAX_DROPPED_FILES || item.kind !== 'file') continue;
    const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
    if (entry) {
      addFiles(await readEntryFiles(entry, MAX_DROPPED_FILES - files.length));
    } else if (typeof item.getAsFile === 'function') {
      addFiles([item.getAsFile()]);
    }
  }

  if (files.length === 0) addFiles(Array.from(dataTransfer?.files || []));
  return files;
}

async function readEntryFiles(entry, limit) {
  if (!entry || limit <= 0) return [];
  if (entry.isFile) {
    return new Promise((resolve) => {
      entry.file((file) => resolve(file ? [file] : []), () => resolve([]));
    });
  }
  if (!entry.isDirectory) return [];

  const entries = await readDirectoryEntries(entry.createReader());
  const files = [];
  for (const child of entries) {
    if (files.length >= limit) break;
    files.push(...await readEntryFiles(child, limit - files.length));
  }
  return files;
}

function readDirectoryEntries(reader) {
  return new Promise((resolve) => {
    const entries = [];
    const readBatch = () => {
      reader.readEntries((batch) => {
        if (!batch.length) {
          resolve(entries);
          return;
        }
        entries.push(...batch);
        readBatch();
      }, () => resolve(entries));
    };
    readBatch();
  });
}
