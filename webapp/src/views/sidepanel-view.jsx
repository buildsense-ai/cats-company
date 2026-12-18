import './tide-review.css';
import { TideFold } from '../widgets/tide-fold';
import { useTaskPointer } from '../utils/tide-task-pointer';
import { readJournal, saveJournal, useJournal } from '../utils/tide-journal';
import { readPicture } from '../utils/tide-picture';
import { ownedTaskAgent, taskModelEnabled } from '../utils/tide-model-policy';
import { useSessionOperations } from '../utils/session-operations';
import { reviewAgentFriend, reviewKey } from '../utils/agent-friend-review';
import React, { useCallback, useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { RunningTasks } from '../widgets/sidebar-access';
import { createPortal } from 'react-dom';
import { api, getAuthRevision, onWSMessage, updateTopicSeq } from '../api';
import t from '../i18n';
import CreateGroup from '../widgets/create-group';
import AddFriend from '../widgets/add-friend';
import FriendRequest from '../widgets/friend-request';
import AgentStoreModal from '../widgets/agent-store-modal';
import MobileChannelBindModal from '../widgets/mobile-channel-bind-modal';
import Avatar from '../widgets/avatar';
import LoadingState from '../widgets/loading-state';
import { useFeedback } from '../components/feedback-system';
import { formatSidebarTime } from '../utils/sidebar-time';
import { readStorageValue, writeStorageValue } from '../utils/storage-access';
import { isConversationProcessMessage } from '../utils/liquid-conversation';
import { createSingleFlightRunner } from '../utils/single-flight-runner';
import { conversationChatWindow, SIDEBAR_CHAT_RENDER_LIMIT, SIDEBAR_CHAT_RENDER_STEP } from '../utils/sidebar-chat-window';
import { MessageCircle, ChevronDown, ImageOff, ImagePlus, Users, UserRound, UserPlus, Zap, Trash2, Smartphone, Settings2, Check, Pencil, TextCursorInput, ChevronRight, UserX, Ban, Bell, BellOff, LoaderCircle, FolderOpen, FolderPlus, WandSparkles, ListChecks } from 'lucide-react';
import { AssistantBadge, Folder, History, MoreHorizontal, Pin, Plus, Search, X } from '../widgets/desktop-icons';

const SIDEBAR_COLLAPSED_STORAGE_PREFIX = 'cc_sidebar_collapsed_v1';
const DEFAULT_COLLAPSED_SECTIONS = { conversations: false, contacts: false, projects: false };
// An opened project folder previews a handful of tasks so a large folder cannot
// swallow the sidebar; the rest stay behind a muted "展开显示" row.
const PROJECT_TASK_PREVIEW_LIMIT = 5;
const SIDEBAR_AUTO_COLLAPSE_DELAY_MS = 420;
const SIDEBAR_TOP_REVEAL_THRESHOLD = 8;
const PINNED_GROUPS_STORAGE_PREFIX = 'cc_pinned_groups_v1';
const PINNED_HISTORY_STORAGE_PREFIX = 'cc_pinned_history_v1';
const HIDDEN_HISTORY_STORAGE_PREFIX = 'cc_hidden_history_v1';
const TASK_STATUS_DISMISSED_STORAGE_PREFIX = 'cc_task_status_dismissed_v1';
// Match the runtime receipt's maximum active lease; silence never implies success.
const LIVE_TASK_PROGRESS_TTL_MS = 6 * 60 * 60 * 1000;
const REPLY_ACTIVITY_TTL_MS = 30_000;
const FRIEND_SYNC_STORAGE_PREFIX = 'cc_friend_sync_v1';

export function shouldAutoCollapseSidebarSection({
  scrollTop,
  scrollHeight,
  clientHeight,
  scrollViewportTop,
  nextSectionTop,
  nextSectionStickyTop,
  tolerance = 1,
}) {
  const safeStickyTop = Number.isFinite(nextSectionStickyTop) ? nextSectionStickyTop : 0;
  const reachedStickyLane = (
    Number.isFinite(scrollViewportTop)
    && Number.isFinite(nextSectionTop)
    && nextSectionTop <= scrollViewportTop + safeStickyTop + tolerance
  );
  const maxScrollTop = Math.max(0, scrollHeight - clientHeight);
  if (maxScrollTop <= 0) return false;

  const reachedScrollableEnd = (
    scrollTop >= maxScrollTop - tolerance
  );

  return reachedStickyLane || reachedScrollableEnd;
}

function sidebarCollapsedStorageKey(uid) {
  return `${SIDEBAR_COLLAPSED_STORAGE_PREFIX}:${uid || 'guest'}`;
}

function pinnedGroupsStorageKey(uid) {
  return `${PINNED_GROUPS_STORAGE_PREFIX}:${uid || 'guest'}`;
}

function pinnedHistoryStorageKey(uid) {
  return `${PINNED_HISTORY_STORAGE_PREFIX}:${uid || 'guest'}`;
}

function hiddenHistoryStorageKey(uid) {
  return `${HIDDEN_HISTORY_STORAGE_PREFIX}:${uid || 'guest'}`;
}

function taskStatusDismissedStorageKey(uid) {
  return `${TASK_STATUS_DISMISSED_STORAGE_PREFIX}:${uid || 'guest'}`;
}

function friendSyncStorageKey(uid) {
  return `${FRIEND_SYNC_STORAGE_PREFIX}:${uid || 'guest'}`;
}

function normalizeCollapsedSections(value) {
  return {
    conversations: typeof value?.conversations === 'boolean'
      ? value.conversations
      : (typeof value?.ai === 'boolean' ? value.ai : DEFAULT_COLLAPSED_SECTIONS.conversations),
    contacts: typeof value?.contacts === 'boolean'
      ? value.contacts
      : (typeof value?.collaboration === 'boolean' ? value.collaboration : DEFAULT_COLLAPSED_SECTIONS.contacts),
    projects: typeof value?.projects === 'boolean' ? value.projects : DEFAULT_COLLAPSED_SECTIONS.projects,
  };
}

function loadCollapsedSections(uid) {
  try {
    const raw = readStorageValue(sidebarCollapsedStorageKey(uid));
    return raw ? normalizeCollapsedSections(JSON.parse(raw)) : { ...DEFAULT_COLLAPSED_SECTIONS };
  } catch (error) {
    console.warn('Failed to restore sidebar collapsed state:', error);
    return { ...DEFAULT_COLLAPSED_SECTIONS };
  }
}

function saveCollapsedSections(uid, next) {
  try {
    writeStorageValue(sidebarCollapsedStorageKey(uid), JSON.stringify(next));
  } catch (error) {
    console.warn('Failed to save sidebar collapsed state:', error);
  }
}

function loadPinnedGroupIds(uid) {
  try {
    const raw = readStorageValue(pinnedGroupsStorageKey(uid));
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.map((value) => String(value || '').trim()).filter(Boolean));
  } catch (error) {
    console.warn('Failed to restore pinned groups:', error);
    return new Set();
  }
}

function savePinnedGroupIds(uid, next) {
  try {
    writeStorageValue(pinnedGroupsStorageKey(uid), JSON.stringify([...next]));
  } catch (error) {
    console.warn('Failed to save pinned groups:', error);
  }
}

function loadPinnedHistoryIds(uid) {
  try {
    const raw = readStorageValue(pinnedHistoryStorageKey(uid));
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.map((value) => String(value || '').trim()).filter(Boolean));
  } catch (error) {
    console.warn('Failed to restore pinned history:', error);
    return new Set();
  }
}

function savePinnedHistoryIds(uid, next) {
  try {
    writeStorageValue(pinnedHistoryStorageKey(uid), JSON.stringify([...next]));
  } catch (error) {
    console.warn('Failed to save pinned history:', error);
  }
}

function loadHiddenHistoryIds(uid) {
  try {
    const raw = readStorageValue(hiddenHistoryStorageKey(uid));
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.map((value) => String(value || '').trim()).filter(Boolean));
  } catch (error) {
    console.warn('Failed to restore hidden history:', error);
    return new Set();
  }
}

function saveHiddenHistoryIds(uid, next) {
  try {
    writeStorageValue(hiddenHistoryStorageKey(uid), JSON.stringify([...next]));
  } catch (error) {
    console.warn('Failed to save hidden history:', error);
  }
}

function loadDismissedTaskStatuses(uid) {
  try {
    const raw = readStorageValue(taskStatusDismissedStorageKey(uid));
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (error) {
    console.warn('Failed to restore dismissed task statuses:', error);
    return {};
  }
}

function saveDismissedTaskStatuses(uid, next) {
  try {
    writeStorageValue(taskStatusDismissedStorageKey(uid), JSON.stringify(next));
  } catch (error) {
    console.warn('Failed to save dismissed task statuses:', error);
  }
}


function SidebarSectionHeader({
  dropProps,
  className = '',
  label,
  expanded,
  onToggle,
  sectionRef = null,
  toggleContent = null,
  status = null,
  action = null,
  children = null,
}) {
  return (
    <div
      {...dropProps}
      ref={sectionRef}
      className={`v3-chat-section cc-sidebar-section-row cc-top-level-section ${className}`.trim()}
      data-expanded={expanded ? 'true' : 'false'}
    >
      <button
        type="button"
        className="cc-section-toggle"
        onPointerDown={(event) => {
          if (event.pointerType === 'mouse' || event.pointerType === 'pen') {
            event.preventDefault();
          }
        }}
        onClick={onToggle}
        aria-expanded={expanded}
      >
        <span>{label}</span>
        <ChevronRight size={14} />
        {toggleContent}
      </button>
      {status}
      {action}
      {children}
    </div>
  );
}

function SidebarItemRow({
  as: Component = 'div',
  className = '',
  active = false,
  level = 1,
  children,
  ...props
}) {
  return (
    <Component
      className={`v3-chat-item cc-sidebar-item-row cc-sidebar-item-level-${level} ${className} ${active ? 'active' : ''}`.trim()}
      data-sidebar-level={level}
      {...props}
    >
      {children}
    </Component>
  );
}

function SidebarRowTrailing({
  className = '',
  children,
  actions = null,
  actionsClassName = '',
}) {
  return (
    <div className={`cc-chat-row-trailing cc-sidebar-row-trailing ${className}`.trim()}>
      {children}
      {actions && (
        <div className={`cc-chat-row-actions cc-sidebar-row-actions ${actionsClassName}`.trim()}>
          {actions}
        </div>
      )}
    </div>
  );
}

// Contacts and assistants share one viewport-aware menu rather than inheriting
// the sidebar's clipped scrolling area. The trigger and the menu remain siblings.
function SidebarFloatingMenu({ anchorRef, onClose, className = '', children, ...props }) {
  const menuRef = useRef(null);
  const initialFocusAppliedRef = useRef(false);
  const [position, setPosition] = useState(null);
  useLayoutEffect(() => {
    const trigger = anchorRef.current;
    const menu = menuRef.current;
    if (!trigger || !menu) return undefined;
    const updatePosition = () => {
      const rect = trigger.getBoundingClientRect();
      const menuRect = menu.getBoundingClientRect();
      const gutter = 8;
      const gap = 4;
      const width = Math.min(Math.max(172, menuRect.width), window.innerWidth - gutter * 2);
      const height = Math.max(44, menu.scrollHeight || menuRect.height);
      const below = window.innerHeight - rect.bottom - gutter - gap;
      const above = rect.top - gutter - gap;
      const opensAbove = height > below && above > below;
      const maxHeight = Math.min(window.innerHeight - gutter * 2,
        Math.max(44, Math.floor(opensAbove ? above : below)));
      const renderedHeight = Math.min(height, maxHeight);
      const preferredTop = opensAbove ? rect.top - gap - renderedHeight : rect.bottom + gap;
      setPosition({
        position: 'fixed', width, maxHeight, overflowY: 'auto', visibility: 'visible',
        left: Math.max(gutter, Math.min(rect.right - width, window.innerWidth - width - gutter)),
        top: Math.max(gutter, Math.min(preferredTop, window.innerHeight - gutter - renderedHeight)),
      });
      menu.dataset.placement = opensAbove ? 'top' : 'bottom';
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [anchorRef]);

  useLayoutEffect(() => {
    // A hidden positioning pass cannot receive focus in real browsers. Wait for
    // the visible style to commit, and never re-focus when scrolling repositions it.
    if (!position || initialFocusAppliedRef.current) return;
    initialFocusAppliedRef.current = true;
    menuRef.current?.querySelector('[role="menuitem"]:not(:disabled)')?.focus({ preventScroll: true });
  }, [position]);

  return createPortal(
    <div
      {...props}
      className={`v3-friend-action-menu cc-sidebar-floating-menu ${className}`}
      role="menu"
      ref={menuRef}
      style={position || { position: 'fixed', top: 0, left: 0, width: 172, visibility: 'hidden' }}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Escape', 'Tab'].includes(event.key)) return;
        event.stopPropagation();
        if (event.key === 'Escape' || event.key === 'Tab') {
          event.preventDefault();
          onClose();
          anchorRef.current?.focus({ preventScroll: true });
          return;
        }
        event.preventDefault();
        const items = Array.from(menuRef.current?.querySelectorAll('[role="menuitem"]:not(:disabled)') || []);
        const current = items.indexOf(document.activeElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
          : event.key === 'ArrowUp' ? (current <= 0 ? items.length - 1 : current - 1)
            : (current + 1) % items.length;
        items[next]?.focus();
      }}
    >
      {children}
    </div>, document.body,
  );
}

export default function ChatListView(props) {
  return <AccountChatList key={props.user?.uid ?? 'guest'} {...props} />;
}

function ProjectPictureMenu({ storageKey, projectId, current, close }) {
  const input = useRef(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function update(file) {
    setBusy(true);
    try {
      const src = file ? await readPicture(file, true) : null;
      const page = readJournal(storageKey);
      const pictures = { ...page.pictures };
      if (src) pictures[projectId] = src;
      else delete pictures[projectId];
      saveJournal(storageKey, { pictures });
      close();
    } catch (e) {
      setError(e.name === 'QuotaExceededError' ? '本机存储空间不足' : '请选择 12 MB 以内的 JPG、PNG 或 WebP 图片');
    } finally {
      setBusy(false);
    }
  }
  return <>
    <input ref={input} type="file" hidden accept="image/jpeg,image/png,image/webp"
      onChange={e => {
        const file = e.target.files[0];
        e.target.value = '';
        if (file) update(file);
      }} />
    <button type="button" role="menuitem" title="仅保存在当前浏览器" disabled={busy}
      onClick={() => input.current.click()}>
      <ImagePlus size={14}/><span>{current ? '更换' : '上传'}项目封面</span>
    </button>
    {current && <button type="button" role="menuitem" disabled={busy} onClick={() => update(null)}>
      <ImageOff size={14}/><span>移除项目封面</span>
    </button>}
    {error && <small role="alert">{error}</small>}
  </>;
}

function AccountChatList({
  tide = false, onCompletedCount,
  activeTopic,
  shortcutsRef,
  onSelectTopic,
  onOpenSearch,
  additionalSidebarTools = null,
  user,
  onlineUsers,
  compact = false,
  unsentTopics,
  onManageGroup,
  onStartAgentTask,
  onNewTask,
  onDeleteHistoryTask,
  onOpenMobileLink,
  onOpenSkillHub,
  onOpenCloudArtifacts,
  newTaskRequest = 0,
  dialogReturnFocusRef,
}) {
  const feedback = useFeedback();
  const [chats, setChats] = useState([]);
  const [conversationsLoaded, setConversationsLoaded] = useState(false);
  const [conversationsError, setConversationsError] = useState(false);
  const [friends, setFriends] = useState([]);
  const [groups, setGroups] = useState([]);
  const [pending, setPending] = useState([]);
  const [agents, setAgents] = useState([]);
  const [projects, setProjects] = useState([]);
  const [projectStatus, setProjectStatus] = useState('loading');
  const projectRead = useRef(0);
  const projectWrite = useRef(false);
  const [createdProject, setCreatedProject] = useState(null);
  const [pinnedProjects, setPinnedProjects] = useState(false);
  const [search, setSearch] = useState('');
  const [deletingTopicId, setDeletingTopicId] = useState('');
  const [showCreateGroup, setShowCreateGroup] = useState(false);
  const [showAddFriend, setShowAddFriend] = useState(false);
  const [addFriendInitialFocus, setAddFriendInitialFocus] = useState('search');
  const [showAgentStore, setShowAgentStore] = useState(false);
  const [agentStoreInitialAgentId, setAgentStoreInitialAgentId] = useState(null);
  const [agentStoreInitialCloudWorker, setAgentStoreInitialCloudWorker] = useState(null);
  const [showNewChat, setShowNewChat] = useState(false);
  const [collapsed, setCollapsed] = useState(() => loadCollapsedSections(user?.uid));
  const [scrollCollapsed, setScrollCollapsed] = useState({ contacts: false, projects: false });
  // Scroll-driven section changes can receive multiple wheel events before
  // React commits the next render. Keep an imperative snapshot so the reverse
  // reveal order remains deterministic across those events.
  const scrollCollapsedRef = useRef(scrollCollapsed);
  scrollCollapsedRef.current = scrollCollapsed;
  const [mobileLinkAgent, setMobileLinkAgent] = useState(null);
  const [mobileLinkGroup, setMobileLinkGroup] = useState(null);
  const [collaborationUpgradeTask, setCollaborationUpgradeTask] = useState(null);
  const [agentActionId, setAgentActionId] = useState('');
  const [receivedRequests, setAgentPendingRequests] = useState([]);
  const operations = useSessionOperations();
  const agentPendingRequests = receivedRequests.filter(request => !operations.get(reviewKey(request.agent_uid, request))?.reviewed);
  const [pinnedGroupIds, setPinnedGroupIds] = useState(() => loadPinnedGroupIds(user?.uid));
  const [pinnedHistoryIds, setPinnedHistoryIds] = useState(() => loadPinnedHistoryIds(user?.uid));
  const trashKey = 'qingjian.trash.v1.' + user?.uid;
  const [removedTasks, setRemovedTasks] = useState(() => {
    try {
      const ids = JSON.parse(readStorageValue(trashKey) || '[]');
      if (Array.isArray(ids)) return new Set(ids.map(String));
    } catch { /* Ignore invalid local history. */ }
    return new Set();
  });
  const updateTrash = (tasks, remove) => {
    const next = new Set(removedTasks);
    for (const {id} of tasks) {
      if (remove) next.add(String(id));
      else next.delete(String(id));
    }
    if (!writeStorageValue(trashKey, JSON.stringify([...next]))) {
      feedback.notify({tone:'warning', message:'浏览器未能保存变更，任务位置没有改变。'});
      return;
    }
    setRemovedTasks(next);
    if (remove) {
      if (historySelectionMode) exitHistorySelectionMode();
      feedback.notify({message:'已移入最近删除，可在本机恢复。'});
    }
  };
  const [showHidden, setShowHidden] = useState(false);
  const [hiddenHistoryIds, setHiddenHistoryIds] = useState(() => loadHiddenHistoryIds(user?.uid));
  const [openFriendMenuId, setOpenFriendMenuId] = useState('');
  const [openChatMenuKey, setOpenChatMenuKey] = useState('');
  const [unreadFriendTopicIds, setUnreadFriendTopicIds] = useState(() => new Set());
  const pictureKey = tide && user?.uid ? 'tide.projects.' + user.uid : null;
  const pictures = useJournal(pictureKey).pictures;
  const [openProjectMenuId, setOpenProjectMenuId] = useState(null);
  const [newTaskProject, setNewTaskProject] = useState(null);
  const [taskPickerProject, setTaskPickerProject] = useState(null);
  const [selectedProjectTaskIds, setSelectedProjectTaskIds] = useState(() => new Set());
  const [showContactActions, setShowContactActions] = useState(false);
  const [friendActionId, setFriendActionId] = useState('');
  const [dismissedTaskStatuses, setDismissedTaskStatuses] = useState(() => loadDismissedTaskStatuses(user?.uid));
  const [pageVisible, setPageVisible] = useState(() => document.visibilityState !== 'hidden');
  const [projectPickerTask, setProjectPickerTask] = useState(null);
  const [showCreateProject, setShowCreateProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [projectActionTopicId, setProjectActionTopicId] = useState('');
  const [expandedProjectIds, setExpandedProjectIds] = useState(() => new Set());
  const [revealedProjectIds, setRevealedProjectIds] = useState(() => new Set());
  const [chatRenderLimit, setChatRenderLimit] = useState(SIDEBAR_CHAT_RENDER_LIMIT);
  const [editingProject, setEditingProject] = useState(null);
  const [projectNameDraft, setProjectNameDraft] = useState('');
  const [projectActionId, setProjectActionId] = useState(null);
  const [editingHistoryTopicId, setEditingHistoryTopicId] = useState('');
  const [historyNameDraft, setHistoryNameDraft] = useState('');
  const [renamingTopicId, setRenamingTopicId] = useState('');
  const [notificationPreferenceTopicId, setNotificationPreferenceTopicId] = useState('');
  const [historySelectionMode, setHistorySelectionMode] = useState(false);
  const [selectedHistoryTopicIds, setSelectedHistoryTopicIds] = useState(() => new Set());
  const [batchAction, setBatchAction] = useState('');
  const [showBatchProjectActions, setShowBatchProjectActions] = useState(false);
  const [showBatchNotificationActions, setShowBatchNotificationActions] = useState(false);
  const [showBatchProjectPicker, setShowBatchProjectPicker] = useState(false);
  const [sidebarTimeNowMs, setSidebarTimeNowMs] = useState(() => Date.now());
  const [compactHistoryPanel, setCompactHistoryPanel] = useState(null);
  const [compactHistoryTooltip, setCompactHistoryTooltip] = useState(null);
  const compactHistoryCloseTimerRef = useRef(null);
  const sidebarAutoCollapseTimerRef = useRef(null);
  const justHiddenHistoryRef = useRef('');
  const activeTopicRef = useRef(activeTopic);
  const userUidRef = useRef(user?.uid);
  const agentMenuTriggerRef = useRef(null);
  const contactMenuTriggerRef = useRef(null);
  const chatMenuTriggerRef = useRef(null);
  const chatsRef = useRef(chats);
  const friendsRef = useRef(friends);
  const agentsRef = useRef(agents);
  const friendSyncPromiseRef = useRef(null);
  const friendSyncQueuedRef = useRef(false);
  const conversationRequestPromiseRef = useRef(null);
  const taskStatusVersionsRef = useRef(new Map());
  // Live receipts may arrive before the first conversation list resolves.
  const initialLiveCompletions = useRef(new Set());
  const sidebarListRef = useRef(null);
  const contactsSectionRef = useRef(null);
  const projectsSectionRef = useRef(null);
  const conversationsSectionRef = useRef(null);
  const previousSidebarScrollTopRef = useRef(0);
  const sidebarPosition = useRef(null);
  const attachSidebarList = useCallback(node => {
    // Capture before React removes the expanded list. An insertion while
    // compact can change the offset of the task the user was reading.
    const list = sidebarListRef.current;
    if (!node && list) {
      // Earlier siblings (the toolbar) can already have unmounted, making
      // the list taller and clamping scrollTop at the end of long histories.
      const clamped = list.scrollTop + list.clientHeight >= list.scrollHeight - 1;
      const scrollTop = clamped ? Math.max(list.scrollTop, previousSidebarScrollTopRef.current) : list.scrollTop;
      const top = list.getBoundingClientRect().top + scrollTop - list.scrollTop;
      const row = Array.from(list.querySelectorAll('[data-history-topic]'))
        .find(item => scrollTop > 0 && item.getBoundingClientRect().bottom > top);
      sidebarPosition.current = {
        uid: user?.uid,
        scrollTop,
        topic: row?.dataset.historyTopic,
        offset: row && row.getBoundingClientRect().top - top,
      };
    }
    sidebarListRef.current = node;
  }, [user?.uid]);

  useEffect(() => {
    const openCloudManager = (event) => {
      const workerUid = Number(event?.detail?.workerUid || 0);
      const tenantName = String(event?.detail?.tenantName || '').trim();
      if (!workerUid && !tenantName && event?.detail?.showAll !== true) return;
      setShowAddFriend(false);
      setAgentStoreInitialAgentId(null);
      setAgentStoreInitialCloudWorker({ workerUid, tenantName });
      setShowAgentStore(true);
    };
    window.addEventListener('cc:open-cloud-worker-manager', openCloudManager);
    const openAgentManager = (event) => {
      setShowAddFriend(false);
      setAgentStoreInitialAgentId(event?.detail?.agentId || null);
      setAgentStoreInitialCloudWorker(null);
      setShowAgentStore(true);
    };
    const openAddAssistant = () => {
      setShowAgentStore(false);
      setAddFriendInitialFocus('invite');
      setShowAddFriend(true);
    };
    window.addEventListener('cc:open-agent-manager', openAgentManager);
    window.addEventListener('cc:open-add-assistant', openAddAssistant);
    return () => {
      window.removeEventListener('cc:open-cloud-worker-manager', openCloudManager);
      window.removeEventListener('cc:open-agent-manager', openAgentManager);
      window.removeEventListener('cc:open-add-assistant', openAddAssistant);
    };
  }, []);
  const pendingSidebarScrollAnchorRef = useRef(null);
  const pendingSidebarRevealRef = useRef('');
  const lastHistorySelectionTopicIdRef = useRef('');

  useEffect(() => {
    scrollCollapsedRef.current = { contacts: false, projects: false };
    setCollapsed(loadCollapsedSections(user?.uid));
    setPinnedGroupIds(loadPinnedGroupIds(user?.uid));
    setPinnedHistoryIds(loadPinnedHistoryIds(user?.uid));
    setHiddenHistoryIds(loadHiddenHistoryIds(user?.uid));
    setDismissedTaskStatuses(loadDismissedTaskStatuses(user?.uid));
    setUnreadFriendTopicIds(new Set());
    setExpandedProjectIds(new Set());
    setRevealedProjectIds(new Set());
    setScrollCollapsed({ contacts: false, projects: false });
    setHistorySelectionMode(false);
    setSelectedHistoryTopicIds(new Set());
    setShowBatchProjectActions(false);
    setShowBatchNotificationActions(false);
    setShowBatchProjectPicker(false);
    lastHistorySelectionTopicIdRef.current = '';
    previousSidebarScrollTopRef.current = 0;
    pendingSidebarScrollAnchorRef.current = null;
    pendingSidebarRevealRef.current = '';
  }, [user?.uid]);

  useLayoutEffect(() => {
    // The anchors of these popovers are replaced when switching rail layouts.
    setOpenFriendMenuId('');
    setOpenChatMenuKey('');
    setOpenProjectMenuId(null);
    setShowContactActions(false);
    clearTimeout(compactHistoryCloseTimerRef.current);
    setCompactHistoryPanel(null);
    setCompactHistoryTooltip(null);
    if (compact) {
      scrollCollapsedRef.current = { contacts: false, projects: false };
      setScrollCollapsed({ contacts: false, projects: false });
      setHistorySelectionMode(false);
      setSelectedHistoryTopicIds(new Set());
      setShowBatchProjectActions(false);
      setShowBatchNotificationActions(false);
      setShowBatchProjectPicker(false);
      lastHistorySelectionTopicIdRef.current = '';
    }
    const list = sidebarListRef.current;
    const saved = sidebarPosition.current;
    if (!compact && list && saved) {
      sidebarPosition.current = null;
      if (saved.uid === user?.uid) {
        const row = saved.topic && Array.from(list.querySelectorAll('[data-history-topic]'))
          .find(item => item.dataset.historyTopic === saved.topic);
        list.scrollTop = row
          ? list.scrollTop + row.getBoundingClientRect().top - list.getBoundingClientRect().top - saved.offset
          : saved.scrollTop;
      }
    }
    previousSidebarScrollTopRef.current = list?.scrollTop || 0;
    pendingSidebarScrollAnchorRef.current = null;
    pendingSidebarRevealRef.current = '';
  }, [compact, user?.uid]);

  useLayoutEffect(() => {
    activeTopicRef.current = activeTopic;
  }, [activeTopic]);

  useEffect(() => {
    userUidRef.current = user?.uid;
    return () => { userUidRef.current = null; };
  }, [user?.uid]);

  useEffect(() => {
    chatsRef.current = chats;
  }, [chats]);

  useEffect(() => {
    friendsRef.current = friends;
  }, [friends]);

  useEffect(() => {
    agentsRef.current = agents;
  }, [agents]);

  useEffect(() => {
    let midnightTimer;
    const scheduleMidnightRefresh = () => {
      const now = new Date();
      const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      midnightTimer = window.setTimeout(() => {
        setSidebarTimeNowMs(Date.now());
        scheduleMidnightRefresh();
      }, Math.max(1000, nextMidnight.getTime() - now.getTime() + 50));
    };
    scheduleMidnightRefresh();
    return () => window.clearTimeout(midnightTimer);
  }, []);

  useEffect(() => {
    const topicId = String(activeTopic || '').trim();
    if (!topicId || !pageVisible) return;
    setUnreadFriendTopicIds((previous) => removeSetValue(previous, topicId));
  }, [activeTopic, pageVisible]);

  const rememberDismissedTaskStatus = (topicId, status) => {
    const normalized = normalizeTaskStatus(status);
    if (!topicId || !isDismissibleTaskStatus(normalized)) return;
    const dismissedKey = taskStatusDismissKey(normalized);
    if (!dismissedKey) return;

    setDismissedTaskStatuses((previous) => {
      if (previous[topicId] === dismissedKey) return previous;
      const next = { ...previous, ...loadDismissedTaskStatuses(userUidRef.current), [topicId]: dismissedKey };
      const keys = Object.keys(next);
      if (keys.length > 200) {
        for (let i = 0; i < keys.length - 200; i += 1) {
          delete next[keys[i]];
        }
      }
      saveDismissedTaskStatuses(userUidRef.current, next);
      return next;
    });
  };

  useEffect(() => {
    if (!activeTopic || !pageVisible || document.visibilityState === 'hidden') return;
    const activeChat = chats.find((chat) => chat.id === activeTopic);
    const status = resolvedSidebarTaskStatus(activeChat);
    if (status) rememberDismissedTaskStatus(activeTopic, status);
  }, [activeTopic, chats, pageVisible]);

  useEffect(() => {
    if (!openFriendMenuId && !openChatMenuKey && !openProjectMenuId && !showContactActions && !showBatchProjectActions && !showBatchNotificationActions) return undefined;
    const closeMenus = () => {
      setOpenFriendMenuId('');
      setOpenChatMenuKey('');
      setOpenProjectMenuId(null);
      setShowContactActions(false);
      setShowBatchProjectActions(false);
      setShowBatchNotificationActions(false);
    };
    const closeMenusFromOutside = (event) => {
      const target = event.target;
      if (target instanceof Element && target.closest([
        '.v3-friend-action-menu',
        '.v3-friend-menu-trigger',
        '.v3-group-menu-trigger',
        '.v3-history-menu-trigger',
        '.cc-project-action-menu',
        '.cc-project-menu-trigger',
        '.cc-contact-section-menu',
        '.cc-contact-section-menu-trigger',
        '.cc-batch-project-menu',
        '.cc-batch-project-trigger',
        '.cc-batch-notification-menu',
        '.cc-batch-notification-trigger',
      ].join(','))) {
        return;
      }
      closeMenus();
    };
    const closeMenusOnEscape = (event) => {
      if (event.key !== 'Escape') return;
      closeMenus();
      if (openFriendMenuId.startsWith('agent:')) agentMenuTriggerRef.current?.focus();
      else if (openFriendMenuId) contactMenuTriggerRef.current?.focus();
      else if (openChatMenuKey) chatMenuTriggerRef.current?.focus();
    };
    document.addEventListener('pointerdown', closeMenusFromOutside);
    document.addEventListener('keydown', closeMenusOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeMenusFromOutside);
      document.removeEventListener('keydown', closeMenusOnEscape);
    };
  }, [openFriendMenuId, openChatMenuKey, openProjectMenuId, showContactActions, showBatchProjectActions, showBatchNotificationActions]);

  useEffect(() => {
    if (!editingHistoryTopicId || renamingTopicId) return undefined;
    const cancelRenameFromOutside = (event) => {
      const row = event.target instanceof Element
        ? event.target.closest('.cc-sidebar-item-row')
        : null;
      if (row?.querySelector('.cc-history-rename-form')?.dataset.topicId === editingHistoryTopicId) return;
      setEditingHistoryTopicId('');
      setHistoryNameDraft('');
    };
    document.addEventListener('pointerdown', cancelRenameFromOutside, true);
    return () => document.removeEventListener('pointerdown', cancelRenameFromOutside, true);
  }, [editingHistoryTopicId, renamingTopicId]);


  useEffect(() => {
    const openNewTask = () => {
      setNewTaskProject(null);
      setShowNewChat(true);
    };
    window.addEventListener('catsco:new-task', openNewTask);
    return () => window.removeEventListener('catsco:new-task', openNewTask);
  }, []);

  const toggleCollapsed = (section) => {
    const list = sidebarListRef.current;
    if (list && section === 'projects') {
      const deep = list.clientHeight > 0 && list.scrollTop > list.clientHeight / 2;
      const expanding = scrollCollapsed.projects || collapsed.projects;
      setPinnedProjects(expanding && deep);
      const header = conversationsSectionRef.current?.getBoundingClientRect();
      const row = Array.from(list.querySelectorAll('.cc-history-item'))
        .find(item => item.getBoundingClientRect().bottom > (header?.bottom || 0));
      if (row && (deep || pinnedProjects)) {
        pendingSidebarScrollAnchorRef.current = {
          row, top: row.getBoundingClientRect().top,
          oldPanelHeight: list.querySelector('.cc-project-reveal')?.offsetHeight || 0,
        };
      }
    }
    if (scrollCollapsed[section]) {
      pendingSidebarRevealRef.current = section;
      const nextScrollCollapsed = { ...scrollCollapsedRef.current, [section]: false };
      scrollCollapsedRef.current = nextScrollCollapsed;
      setScrollCollapsed(nextScrollCollapsed);
      return;
    }
    if ((section === 'contacts' || section === 'projects') && collapsed[section]) {
      pendingSidebarRevealRef.current = section;
    }
    setCollapsed((prev) => {
      const next = { ...prev, [section]: !prev[section] };
      saveCollapsedSections(user?.uid, next);
      return next;
    });
  };

  const togglePinnedGroup = (topicId) => {
    setPinnedGroupIds((prev) => {
      const next = new Set(prev);
      const key = String(topicId || '').trim();
      if (!key) return prev;
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      savePinnedGroupIds(user?.uid, next);
      return next;
    });
  };

  const togglePinnedTask = useCallback((chat) => {
    const key = String(chat?.id || '').trim();
    if (!key) return;
    const isPinned = pinnedHistoryIds.has(key) || (chat?.isGroup && pinnedGroupIds.has(key));
    setPinnedHistoryIds((previous) => {
      const next = new Set(previous);
      if (isPinned) next.delete(key);
      else next.add(key);
      savePinnedHistoryIds(user?.uid, next);
      return next;
    });
    if (chat?.isGroup && pinnedGroupIds.has(key)) {
      setPinnedGroupIds((previous) => {
        const next = new Set(previous);
        next.delete(key);
        savePinnedGroupIds(user?.uid, next);
        return next;
      });
    }
    setOpenChatMenuKey('');
  }, [pinnedHistoryIds, pinnedGroupIds, user?.uid]);

  const toggleTaskMenu = useCallback((menuKey, trigger) => {
    setOpenFriendMenuId('');
    if (menuKey) chatMenuTriggerRef.current = trigger;
    setOpenChatMenuKey(menuKey);
  }, []);

  const hideHistoryTask = (topicId) => {
    setHiddenHistoryIds((prev) => {
      const key = String(topicId || '').trim();
      if (!key || prev.has(key)) return prev;
      justHiddenHistoryRef.current = key;
      const next = new Set(prev);
      next.add(key);
      saveHiddenHistoryIds(user?.uid, next);
      return next;
    });
  };

  const restoreHistoryTask = (topicId) => {
    setHiddenHistoryIds((prev) => {
      const key = String(topicId || '').trim();
      if (!key || !prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      saveHiddenHistoryIds(user?.uid, next);
      return next;
    });
  };

  useEffect(() => {
    const key = String(activeTopic || '').trim();
    if (justHiddenHistoryRef.current && justHiddenHistoryRef.current !== key) {
      justHiddenHistoryRef.current = '';
    }
    if (!key || justHiddenHistoryRef.current === key || !hiddenHistoryIds.has(key)) return;
    const reopenedTask = chats.some((chat) => String(chat.id) === key && isHistoryTask(chat));
    if (reopenedTask) restoreHistoryTask(key);
  }, [activeTopic, chats, hiddenHistoryIds]);

  const loadAgentPendingRequests = async (nextAgents) => {
    const ownedAgents = (nextAgents || []).filter(isOwnedAgent);
    if (ownedAgents.length === 0) {
      setAgentPendingRequests([]);
      return;
    }

    const results = await Promise.all(ownedAgents.map(async (agent) => {
      const agentId = agent.uid || agent.id;
      if (!agentId) return { agentId: '', requests: [] };
      try {
        const res = await api.getPendingRequests(agentId);
        return {
          agentId: String(agentId),
          requests: (res.requests || []).map((request) => ({
            ...request,
            agent_uid: agentId,
            agent_name: agent.display_name || agent.username || `助手 ${agentId}`,
          })),
        };
      } catch (error) {
        console.warn(`Failed to load friend requests for Agent ${agentId}:`, error);
        return { agentId: String(agentId), requests: null };
      }
    }));
    const ownedAgentIds = new Set(results.map((result) => result.agentId).filter(Boolean));
    setAgentPendingRequests((previous) => results.flatMap((result) => {
      if (result.requests) return result.requests;
      return previous.filter((request) => (
        ownedAgentIds.has(String(request.agent_uid))
        && String(request.agent_uid) === result.agentId
      ));
    }));
  };

  const syncFriendState = () => {
    // A hidden tab keeps polling friends, pending invites and agents every time a
    // presence or storage event lands. Nothing on screen can change while the tab
    // is hidden, so skip it and let the visibility handler sync on return.
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return Promise.resolve();
    }
    if (friendSyncPromiseRef.current) {
      friendSyncQueuedRef.current = true;
      return friendSyncPromiseRef.current;
    }

    const syncPromise = (async () => {
      const [friendResult, pendingResult, agentResult] = await Promise.all([
        api.getFriends()
          .then((value) => ({ value }))
          .catch((error) => ({ error })),
        api.getPendingRequests()
          .then((value) => ({ value }))
          .catch((error) => ({ error })),
        api.getAgents()
          .then((value) => ({ value }))
          .catch((error) => ({ error })),
      ]);

      if (!friendResult.error && Array.isArray(friendResult.value?.friends)) {
        setFriends(friendResult.value.friends);
      }
      if (!pendingResult.error && Array.isArray(pendingResult.value?.requests)) {
        setPending(pendingResult.value.requests);
      }

      const nextAgents = !agentResult.error && Array.isArray(agentResult.value?.agents)
        ? agentResult.value.agents
        : agentsRef.current;
      if (!agentResult.error && Array.isArray(agentResult.value?.agents)) {
        setAgents(nextAgents);
      }
      await loadAgentPendingRequests(nextAgents);

      [friendResult, pendingResult, agentResult].forEach((result) => {
        if (result.error) console.warn('Failed to synchronize friend data:', result.error);
      });
    })();

    friendSyncPromiseRef.current = syncPromise;
    syncPromise.finally(() => {
      if (friendSyncPromiseRef.current === syncPromise) {
        friendSyncPromiseRef.current = null;
      }
      if (friendSyncQueuedRef.current) {
        friendSyncQueuedRef.current = false;
        syncFriendState();
      }
    });
    return syncPromise;
  };

  const broadcastFriendSync = () => {
    try {
      writeStorageValue(friendSyncStorageKey(userUidRef.current), JSON.stringify({
        at: Date.now(),
        nonce: Math.random().toString(36).slice(2),
      }));
    } catch (error) {
      console.warn('Failed to notify other tabs about friend changes:', error);
    }
  };

  const requestConversations = () => {
    if (conversationRequestPromiseRef.current) return conversationRequestPromiseRef.current;

    const requestPromise = Promise.resolve()
      .then(() => {
        const taskStatusVersions = new Map(taskStatusVersionsRef.current);
        return api.getConversations().then(result => ({ ...result, taskStatusVersions }));
      })
      .finally(() => {
        if (conversationRequestPromiseRef.current === requestPromise) {
          conversationRequestPromiseRef.current = null;
        }
      });

    conversationRequestPromiseRef.current = requestPromise;
    return requestPromise;
  };

  const applyConversations = (result) => {
    if (userUidRef.current !== user?.uid) return result;
    if (!Array.isArray(result?.conversations)) throw new Error('conversation response is invalid');
    const incoming = result.conversations.map(conversationSummaryToChat);
    if (user?.uid && initialLiveCompletions.current) {
      const dismissed = loadDismissedTaskStatuses(user.uid);
      if (!dismissed.historyInitialized) {
        for (const chat of incoming) {
          if (chat.taskStatus?.state === 'completed' && !dismissed[chat.id]
            && !initialLiveCompletions.current.has(chat.id)) {
            dismissed[chat.id] = taskStatusDismissKey(chat.taskStatus);
          }
        }
        dismissed.historyInitialized = true;
        saveDismissedTaskStatuses(user.uid, dismissed);
      }
      setDismissedTaskStatuses(dismissed);
      initialLiveCompletions.current = null;
    }
    setChats(previous => reconcileConversationTaskStatuses(
      incoming, previous,
      result.taskStatusVersions, taskStatusVersionsRef.current,
    ));
    setConversationsLoaded(true);
    setConversationsError(false);
    return result;
  };

  const loadProjects = async () => {
    const id = ++projectRead.current;
    setProjectStatus('loading');
    try {
      const response = await api.getProjects();
      if (id !== projectRead.current) return;
      setProjects(response.projects || []);
      setProjectStatus('ready');
    } catch {
      if (id === projectRead.current) setProjectStatus('failed');
    }
  };

  const loadAll = async () => {
    void loadProjects();
    try {
      const [resC, resF, resG, resP, resA] = await Promise.all([
        requestConversations().then(applyConversations).catch((error) => {
          setConversationsLoaded(true);
          setConversationsError(true);
          return { error };
        }),
        api.getFriends().catch(()=>({})),
        api.getGroups().catch(()=>({})),
        api.getPendingRequests().catch(()=>({})),
        api.getAgents().catch(()=>({})),
      ]);
      const groups = resG.groups || [];
      const friends = resF.friends || [];
      const fallbackConversations = resC.error
        ? [...groups.map(groupToConversation), ...friends.map((friend) => friendToConversation(user.uid, friend))]
        : [];
      if (resC.error) setChats(previous => previous.length ? previous : fallbackConversations);
      setFriends(friends);
      setGroups(groups);
      if (resC.error) {
        console.error('Failed to load conversations, falling back to groups:', resC.error);
      }
      setPending(resP.requests || []);
      const nextAgents = resA.agents || [];
      setAgents(nextAgents);
      await loadAgentPendingRequests(nextAgents);
    } catch (e) {
      console.error('Failed to load sidebar data:', e);
      setConversationsLoaded(true);
      setConversationsError(true);
    }
  };

  const refreshConversations = () => {
    setConversationsError(false);
    setConversationsLoaded(false);
    return requestConversations()
      .then(applyConversations)
      .catch((error) => {
        console.warn('Failed to refresh conversations after returning online:', error);
        setConversationsLoaded(true);
        setConversationsError(true);
      });
  };

  useEffect(() => { loadAll(); }, []);

  useEffect(() => {
    const reload = () => loadAll();
    window.addEventListener('cc:data-changed', reload);
    return () => window.removeEventListener('cc:data-changed', reload);
  }, []);

  useEffect(() => {
    // A tab switch fires `visibilitychange` and `focus` back to back, and a
    // reconnect fires `online`/`pageshow` with them. Each used to start a full
    // friend sync plus a conversation refresh, so one switch cost two identical
    // rounds of requests. The first signal starts the round; the ones that
    // travel with it join it instead of firing a second copy.
    const burst = createSingleFlightRunner(() => Promise.all([
      syncFriendState(),
      refreshConversations(),
    ]));
    const syncWhenVisible = () => {
      setPageVisible(document.visibilityState !== 'hidden');
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        burst.schedule();
      }
    };
    const syncFromOtherTab = (event) => {
      if (event.key === friendSyncStorageKey(userUidRef.current)) {
        syncFriendState();
      }
      if (event.key === taskStatusDismissedStorageKey(userUidRef.current)) {
        setDismissedTaskStatuses(loadDismissedTaskStatuses(userUidRef.current));
      }
    };
    document.addEventListener('visibilitychange', syncWhenVisible);
    window.addEventListener('online', syncWhenVisible);
    window.addEventListener('pageshow', syncWhenVisible);
    window.addEventListener('focus', syncWhenVisible);
    window.addEventListener('storage', syncFromOtherTab);
    return () => {
      burst.cancel();
      document.removeEventListener('visibilitychange', syncWhenVisible);
      window.removeEventListener('online', syncWhenVisible);
      window.removeEventListener('pageshow', syncWhenVisible);
      window.removeEventListener('focus', syncWhenVisible);
      window.removeEventListener('storage', syncFromOtherTab);
    };
  }, []);

  useEffect(() => {
    const unsub = onWSMessage((msg) => {
      if (msg?._type === 'ws_open' || msg?.friend) {
        syncFriendState();
      }
      if (msg?._type === 'ws_open') refreshConversations();
      const typing = msg.info?.what === 'kp';
      if (typing || isTransientStreamEvent(msg.data)) {
        const event = typing ? msg.info : msg.data;
        const sender = numericUid(event.from_uid ?? event.from);
        const chat = chatsRef.current.find(item => item.id === event.topic);
        if (!chat || !sender || sender === numericUid(userUidRef.current)) return;
        const knownAgent = agentsRef.current.some(agent => numericUid(agent.id ?? agent.uid) === sender);
        if (!isSidebarAgentSender(chat, sender, knownAgent)) return;
        const now = Date.now();
        const update = item => sidebarReplyActivity(item, event, sender, now);
        // Most tokens belong to a lease that is already visible.
        const cancelling = event.type === 'stream_cancel' || event.metadata?.stream_event === 'cancel';
        if (!cancelling && update(chat) === chat.taskProgress) return;
        setChats(previous => previous.map(item => {
          if (item.id !== event.topic) return item;
          const taskProgress = update(item);
          return taskProgress === item.taskProgress ? item : { ...item, taskProgress };
        }));
        return;
      }
      // Stream fragments are transport-only and may arrive once per token; the
      // persisted reply that follows updates the preview, time and ordering.
      if (msg.data && !isTransientStreamEvent(msg.data)) {
        const topicId = msg.data.topic;
        const seq = msg.data.seq_id || msg.data.seq;
        const senderUid = numericUid(msg.data.from_uid ?? msg.data.from);
        const currentChat = chatsRef.current.find((chat) => chat.id === topicId);
        const isKnownFriend = currentChat
          ? !currentChat.isGroup && !currentChat.isBot
          : friendsRef.current.some((friend) => numericUid(friend?.id ?? friend?.uid) === senderUid);
        const isKnownAgent = agentsRef.current.some((agent) => (
          numericUid(agent?.id ?? agent?.uid) === senderUid
        ));
        const isUnreadFriendMessage = String(topicId || '').startsWith('p2p_')
          && senderUid > 0
          && senderUid !== numericUid(userUidRef.current)
          && isKnownFriend
          && !isKnownAgent
          && (activeTopicRef.current !== topicId || document.visibilityState === 'hidden');
        if (isUnreadFriendMessage) {
          setUnreadFriendTopicIds((previous) => addSetValue(previous, topicId));
        }
        updateTopicSeq(topicId, seq);
        setChats((prev) => {
          const idx = prev.findIndex((c) => c.id === topicId);
          if (idx !== -1) {
            const taskProgress = sidebarTaskProgressFromMessage(prev[idx], msg.data, isKnownAgent);
            if (taskProgress !== prev[idx].taskProgress && taskProgress) {
              taskStatusVersionsRef.current.set(topicId, (taskStatusVersionsRef.current.get(topicId) || 0) + 1);
            }
            const updated = {
              ...prev[idx],
              taskProgress,
              preview: summarizeMessage({ content: msg.data.content }),
              time: formatSidebarTime(Date.now()),
              lastTimeMs: Date.now(),
              seq: Math.max(Number(prev[idx].seq || 0), Number(seq || 0)),
            };
            return [updated, ...prev.filter((c) => c.id !== topicId)];
          }
          if (topicId.startsWith('grp_') || topicId.startsWith('p2p_')) {
            loadAll();
          }
          return prev;
        });
      }

      const taskStatus = normalizeTaskStatus(msg.task_status || msg.ctrl?.params?.task_status);
      if (taskStatus?.topic_id) {
        const topicId = taskStatus.topic_id;
        if (taskStatus.state === 'completed') initialLiveCompletions.current?.add(topicId);
        const updatedAtMs = taskStatusUpdatedMs(taskStatus) || Date.now();
        setChats((previous) => {
          const index = previous.findIndex((chat) => chat.id === topicId);
          if (index === -1) {
            if (topicId.startsWith('grp_') || topicId.startsWith('p2p_')) loadAll();
            return previous;
          }
          const currentStatus = previous[index].taskStatus;
          const taskProgress = settleSidebarTaskProgress(previous[index].taskProgress, msg.task_status_source || taskStatus);
          const retainCurrentStatus = () => taskProgress === previous[index].taskProgress ? previous
            : previous.map((chat, itemIndex) => itemIndex === index ? { ...chat, taskProgress } : chat);
          if (taskStatusUpdatedMs(currentStatus) && taskStatusUpdatedMs(taskStatus)
            && compareTaskStatusUpdated(taskStatus, currentStatus) < 0) return retainCurrentStatus();
          if (isSameTaskRun(previous[index].taskStatus, taskStatus)
            && isDismissibleTaskStatus(previous[index].taskStatus) && !isDismissibleTaskStatus(taskStatus)) return retainCurrentStatus();

          // Rejected/replayed events must not invalidate a newer REST result.
          taskStatusVersionsRef.current.set(topicId, (taskStatusVersionsRef.current.get(topicId) || 0) + 1);

          const updated = {
            ...previous[index],
            taskStatus,
            taskProgress,
            time: formatSidebarTime(updatedAtMs),
            lastTimeMs: Math.max(updatedAtMs, previous[index].lastTimeMs || 0),
          };
          return [updated, ...previous.filter((_, itemIndex) => itemIndex !== index)];
        });
      }

      if (msg.pres && msg.pres.what && msg.pres.what.startsWith('group_')) { loadAll(); }
      if (msg.pres && msg.pres.what === 'members_invited') { loadAll(); }
      // 同步 Bot 在线/离线状态到会话列表
      if (msg.pres && (msg.pres.what === 'on' || msg.pres.what === 'off')) {
        const rawUid = msg.pres.src || '';
        const uid = rawUid.startsWith('usr') ? parseInt(rawUid.slice(3), 10) : parseInt(rawUid, 10);
        if (uid > 0) {
          setChats((prev) => prev.map((c) => {
            if (!c.isGroup && c.friendId === uid) {
              return { ...c, isOnline: msg.pres.what === 'on' };
            }
            return c;
          }));
        }
      }
    });
    return () => unsub();
  }, []);

  const handleGroupCreated = (created) => {
    const group = normalizeCreatedGroup(created);
    if (group) {
      const topicId = created.topic || `grp_${group.id}`;
      const createdAtMs = toTimeMs(group.created_at) || Date.now();
      setChats((prev) => [
        {
          id: topicId,
          groupId: group.id,
          name: group.name,
          preview: '',
          time: formatSidebarTime(createdAtMs),
          lastTimeMs: createdAtMs,
          createdAtMs,
          isGroup: true,
          avatar_url: group.avatar_url,
          hasBot: Boolean(group.has_bot),
          isAgentTask: Boolean(group.is_agent_task || group.kind === 'agent_task'),
          memberCount: Number(group.member_count || 0),
          agentIds: taskAgentIdsFromPayload(group),
          memberIds: normalizedEntityIds(group.member_ids),
          seq: 0,
        },
        ...prev.filter((chat) => chat.id !== topicId),
      ]);
      setGroups((prev) => [group, ...prev.filter((item) => String(item.id) !== String(group.id))]);
    }
    loadAll();
  };
  const handleAccept = async (userId) => {
    try {
      await api.acceptFriend(userId);
      await loadAll();
      broadcastFriendSync();
      feedback.notify({ tone: 'success', message: '已接受好友申请' });
    } catch (err) {
      feedback.notify({ tone: 'error', title: '接受失败', message: err.message || '请稍后重试' });
    }
  };
  const handleReject = async (userId) => {
    try {
      await api.rejectFriend(userId);
      await loadAll();
      broadcastFriendSync();
      feedback.notify({ tone: 'info', message: '已拒绝好友申请' });
    } catch (err) {
      feedback.notify({ tone: 'error', title: '拒绝失败', message: err.message || '请稍后重试' });
    }
  };
  const groupOwnerById = useMemo(
    () => new Map(groups.map((group) => [String(group.id), String(group.owner_id)])),
    [groups],
  );

  const handleReviewAgentRequest = async (request, action) => {
    const agentId = request?.agent_uid;
    const fromUID = request?.from_user_id;
    if (!agentId || !fromUID) return;
    try {
      if (!await reviewAgentFriend(agentId, request, action)) return;
      await loadAll();
      broadcastFriendSync();
      window.dispatchEvent(new Event('cc:data-changed'));
      feedback.notify({
        tone: 'success',
        message: action === 'accept' ? '已接受助手好友申请' : '已拒绝助手好友申请',
      });
    } catch (err) {
      feedback.notify({ tone: 'error', title: '操作失败', message: err.message || '处理助手好友申请失败' });
    }
  };

  const handleRemoveAgent = async (agent) => {
    const agentId = agent?.uid || agent?.id;
    if (!agentId || isOwnedAgent(agent)) return;
    const confirmed = await feedback.confirm({
      title: '移除 AI 助手？',
      message: `将从列表中移除“${agent.display_name || agent.username}”。这只会解除好友关系，不会删除对方创建的虚拟员工。`,
      confirmLabel: '移除',
      tone: 'danger',
    });
    if (!confirmed) return;
    try {
      setAgentActionId(String(agentId));
      await api.removeFriend(agentId);
      const topicId = agent.topic_id || p2pTopicId(user.uid, agentId);
      if (activeTopic === topicId) {
        onSelectTopic(null);
      }
      await loadAll();
      broadcastFriendSync();
      window.dispatchEvent(new Event('cc:data-changed'));
      feedback.notify({ tone: 'success', message: '已移除助手' });
    } catch (err) {
      feedback.notify({ tone: 'error', title: '移除失败', message: err.message || '移除助手失败' });
    } finally {
      setAgentActionId('');
    }
  };

  const handleFriendAction = async (chat, action) => {
    const friendId = chat?.friendId;
    if (!friendId) return;
    const isBlock = action === 'block';
    const confirmed = await feedback.confirm({
      title: isBlock ? `拉黑“${chat.name}”？` : `删除好友“${chat.name}”？`,
      message: isBlock ? '拉黑后，对方将无法再向你发送消息。' : '删除后，需要重新添加才能恢复好友关系。',
      confirmLabel: isBlock ? '拉黑' : '删除',
      tone: 'danger',
    });
    if (!confirmed) return;

    try {
      setFriendActionId(String(friendId));
      if (isBlock) {
        await api.blockUser(friendId);
      } else {
        await api.removeFriend(friendId);
      }
      if (activeTopic === chat.id) onSelectTopic(null);
      setOpenFriendMenuId('');
      await loadAll();
      broadcastFriendSync();
      window.dispatchEvent(new Event('cc:data-changed'));
      feedback.notify({ tone: 'success', message: isBlock ? '已拉黑好友' : '已删除好友' });
    } catch (err) {
      feedback.notify({
        tone: 'error',
        title: isBlock ? '拉黑失败' : '删除失败',
        message: err.message || (isBlock ? '拉黑好友失败' : '删除好友失败'),
      });
    } finally {
      setFriendActionId('');
    }
  };

  const handleDeleteGroup = async ({ groupId, topicId, name }) => {
    if (!groupId || !topicId) return;

    const confirmed = await feedback.confirm({
      title: `永久删除群聊“${name}”？`,
      message: '删除后会移除群聊、所有成员和聊天记录，且无法恢复。',
      confirmLabel: '永久删除',
      tone: 'danger',
    });
    if (!confirmed) return;

    setDeletingTopicId(topicId);
    try {
      await api.disbandGroup(groupId);
      if (activeTopic === topicId) {
        onSelectTopic(null);
      }
      await loadAll();
      window.dispatchEvent(new Event('cc:data-changed'));
      feedback.notify({ tone: 'success', message: '群聊已删除' });
    } catch (err) {
      feedback.notify({ tone: 'error', title: '删除失败', message: err.message || '删除群聊失败' });
    } finally {
      setDeletingTopicId('');
    }
  };

  const handleSelectAgent = (agent) => {
    const agentId = agent.uid || agent.id;
    if (!agentId) return;
    onStartAgentTask?.(agent);
  };

  const openNewTaskDialog = (project = null) => {
    if (onNewTask) {
      onNewTask({
        projectId: Number(project?.id || 0),
        projectName: String(project?.name || ''),
      });
      return;
    }
    setNewTaskProject(project);
    setShowNewChat(true);
  };

  useEffect(() => {
    if (newTaskRequest > 0) {
      setNewTaskProject(null);
      setShowNewChat(true);
    }
  }, [newTaskRequest]);

  const closeNewTaskDialog = () => {
    setShowNewChat(false);
    setNewTaskProject(null);
  };

  const handleNewChatWithAgent = (agent) => {
    const agentId = agent.uid || agent.id;
    if (!agentId) return;
    const project = newTaskProject;
    closeNewTaskDialog();
    if (project) {
      onStartAgentTask?.(agent, {
        projectId: Number(project.id),
        projectName: String(project.name || ''),
      });
    } else {
      onStartAgentTask?.(agent);
    }
  };

  const trimmedSearch = search.trim();
  const lowerSearch = trimmedSearch.toLowerCase();
  const isSearching = trimmedSearch.length > 0;
  const contactsCollapsed = collapsed.contacts || scrollCollapsed.contacts;
  const projectsCollapsed = collapsed.projects || scrollCollapsed.projects;
  const hasOtherExpandedSection = !collapsed.conversations || !collapsed.projects;

  useLayoutEffect(() => {
    const list = sidebarListRef.current;
    if (!list) return;

    const anchor = pendingSidebarScrollAnchorRef.current;
    if (anchor?.row?.isConnected) {
      const height = list.querySelector('.cc-project-reveal')?.offsetHeight || 0;
      list.style.setProperty('--cc-project-reveal-height', height + 'px');
      list.scrollTop += anchor.row.getBoundingClientRect().top - anchor.top + anchor.oldPanelHeight - height;
      previousSidebarScrollTopRef.current = list.scrollTop;
      pendingSidebarRevealRef.current = '';
      pendingSidebarScrollAnchorRef.current = null;
      return;
    }
    if (projectsCollapsed || !pinnedProjects) list.style.removeProperty('--cc-project-reveal-height');
    const revealSection = pendingSidebarRevealRef.current;
    if (revealSection) {
      const first = list.querySelector(revealSection === 'projects'
        ? '.cc-project-row, .cc-project-empty' : '.cc-contact-item, .cc-contacts-empty');
      const header = revealSection === 'projects' ? projectsSectionRef.current : contactsSectionRef.current;
      if (first && header) {
        const offset = first.getBoundingClientRect().top - header.getBoundingClientRect().bottom;
        if (offset < 0) list.scrollTop = Math.max(0, list.scrollTop + offset);
      }
      pendingSidebarRevealRef.current = '';
      pendingSidebarScrollAnchorRef.current = null;
      previousSidebarScrollTopRef.current = list.scrollTop;
      return;
    }

    const pendingAnchor = pendingSidebarScrollAnchorRef.current;
    if (!pendingAnchor) {
      pendingSidebarScrollAnchorRef.current = null;
      return;
    }
    const heightDelta = list.scrollHeight - pendingAnchor.scrollHeight;
    list.scrollTop = Math.max(0, pendingAnchor.scrollTop + heightDelta);
    pendingSidebarScrollAnchorRef.current = null;
    previousSidebarScrollTopRef.current = list.scrollTop;
  }, [contactsCollapsed, projectsCollapsed, pinnedProjects]);

  useLayoutEffect(() => {
    const list = sidebarListRef.current;
    const panel = list?.querySelector('.cc-project-reveal');
    if (!panel || typeof ResizeObserver === 'undefined') return undefined;
    const resize = new ResizeObserver(() => {
      list.style.setProperty('--cc-project-reveal-height', panel.offsetHeight + 'px');
    });
    resize.observe(panel);
    return () => resize.disconnect();
  }, [pinnedProjects, projectsCollapsed, isSearching, compact]);

  useEffect(() => {
    const list = sidebarListRef.current;
    if (compact || historySelectionMode || !list) return undefined;

    const clearAutoCollapseTimer = () => {
      if (sidebarAutoCollapseTimerRef.current != null) {
        window.clearTimeout(sidebarAutoCollapseTimerRef.current);
        sidebarAutoCollapseTimerRef.current = null;
      }
    };
    clearAutoCollapseTimer();
    previousSidebarScrollTopRef.current = list.scrollTop;
    const coarsePointer = window.matchMedia?.('(hover: none), (pointer: coarse)')?.matches ?? false;
    const focusSectionToggleBeforeCollapse = (sectionRef, boundaryRef = null) => {
      const activeElement = document.activeElement;
      const sectionHeader = sectionRef.current;
      const boundary = boundaryRef?.current || null;
      if (!(activeElement instanceof HTMLElement) || !sectionHeader) return;

      let contentNode = sectionHeader.nextElementSibling;
      while (contentNode && contentNode !== boundary) {
        if (contentNode.contains(activeElement)) {
          sectionHeader.querySelector('.cc-section-toggle')?.focus();
          return;
        }
        contentNode = contentNode.nextElementSibling;
      }
    };
    const scheduleAutoCollapse = () => {
      clearAutoCollapseTimer();
      sidebarAutoCollapseTimerRef.current = window.setTimeout(() => {
        sidebarAutoCollapseTimerRef.current = null;
        evaluateSidebarScrollSections({ allowUnchangedScrollTop: true, commit: true });
      }, SIDEBAR_AUTO_COLLAPSE_DELAY_MS);
    };
    const evaluateSidebarScrollSections = ({ allowUnchangedScrollTop = false, allowUpwardAtTop = false, commit = false } = {}) => {
      const nextScrollTop = list.scrollTop;
      const isScrollingDown = nextScrollTop > previousSidebarScrollTopRef.current + 0.5;
      const isScrollingUp = nextScrollTop < previousSidebarScrollTopRef.current - 0.5;
      previousSidebarScrollTopRef.current = nextScrollTop;

      if (isSearching || coarsePointer) return;

      // Sections collapsed by the downward scroll path return in the reverse
      // order as the user reaches the top again. Restore one section per
      // upward arrival at the top so the history rows stay anchored there.
      if ((isScrollingUp || allowUpwardAtTop) && nextScrollTop <= SIDEBAR_TOP_REVEAL_THRESHOLD) {
        const collapsedSnapshot = scrollCollapsedRef.current;
        if (collapsedSnapshot.projects) {
          const nextCollapsed = { ...collapsedSnapshot, projects: false };
          scrollCollapsedRef.current = nextCollapsed;
          setScrollCollapsed(nextCollapsed);
          return;
        }
        if (collapsedSnapshot.contacts) {
          const nextCollapsed = { ...collapsedSnapshot, contacts: false };
          scrollCollapsedRef.current = nextCollapsed;
          setScrollCollapsed(nextCollapsed);
          return;
        }
      }

      if (!isScrollingDown && !allowUnchangedScrollTop) return;

      const scrollViewportTop = list.getBoundingClientRect().top + list.clientTop;
      const projectsSection = projectsSectionRef.current;
      const conversationsSection = conversationsSectionRef.current;
      const projectsRect = projectsSection?.getBoundingClientRect();
      const conversationsRect = conversationsSection?.getBoundingClientRect();
      const hasReachedAutoCollapseBoundary = (section, sectionRect) => {
        const computedStickyTop = Number.parseFloat(window.getComputedStyle(section).top);
        return shouldAutoCollapseSidebarSection({
          scrollTop: nextScrollTop,
          scrollHeight: list.scrollHeight,
          clientHeight: list.clientHeight,
          scrollViewportTop,
          nextSectionTop: sectionRect.top,
          nextSectionStickyTop: computedStickyTop,
        });
      };

      if (
        !contactsCollapsed
        && hasOtherExpandedSection
        && projectsSection
        && projectsRect
        && hasReachedAutoCollapseBoundary(projectsSection, projectsRect)
        && !showContactActions
        && !openFriendMenuId
        && !openChatMenuKey
      ) {
        if (!commit) {
          scheduleAutoCollapse();
          return;
        }
        focusSectionToggleBeforeCollapse(contactsSectionRef, projectsSectionRef);
        pendingSidebarScrollAnchorRef.current = {
          scrollTop: list.scrollTop,
          scrollHeight: list.scrollHeight,
        };
        setScrollCollapsed((previous) => {
          const nextCollapsed = previous.contacts ? previous : { ...previous, contacts: true };
          scrollCollapsedRef.current = nextCollapsed;
          return nextCollapsed;
        });
        return;
      }

      if (
        contactsCollapsed
        && !pinnedProjects
        && !projectsCollapsed
        && conversationsSection
        && projectsRect
        && conversationsRect
        && hasReachedAutoCollapseBoundary(conversationsSection, conversationsRect)
        && openProjectMenuId == null
        && !openChatMenuKey
      ) {
        if (!commit) {
          scheduleAutoCollapse();
          return;
        }
        focusSectionToggleBeforeCollapse(projectsSectionRef, conversationsSectionRef);
        pendingSidebarScrollAnchorRef.current = {
          scrollTop: list.scrollTop,
          scrollHeight: list.scrollHeight,
        };
        setScrollCollapsed((previous) => {
          const nextCollapsed = previous.projects ? previous : { ...previous, projects: true };
          scrollCollapsedRef.current = nextCollapsed;
          return nextCollapsed;
        });
      }
    };
    const onSidebarScroll = () => {
      clearAutoCollapseTimer();
      evaluateSidebarScrollSections();
    };
    const onSidebarWheel = (event) => {
      if (event.ctrlKey || event.metaKey || event.target?.closest?.('.cc-project-reveal')) return;

      if (event.deltaY < 0 && list.scrollTop <= SIDEBAR_TOP_REVEAL_THRESHOLD) {
        clearAutoCollapseTimer();
        evaluateSidebarScrollSections({ allowUnchangedScrollTop: true, allowUpwardAtTop: true });
        return;
      }
      if (event.deltaY <= 0) return;

      clearAutoCollapseTimer();
      const maxScrollTop = Math.max(0, list.scrollHeight - list.clientHeight);
      if (maxScrollTop <= 0 || list.scrollTop < maxScrollTop - 1) return;

      // A wheel gesture at the scroll limit does not emit another scroll event.
      // Evaluate once more so each additional downward gesture can collapse the
      // next sticky section without collapsing multiple sections in one frame.
      evaluateSidebarScrollSections({ allowUnchangedScrollTop: true });
    };

    list.addEventListener('scroll', onSidebarScroll, { passive: true });
    // Capture wheel events from sticky headers and their child rows too. At the
    // scroll limit the browser may not emit a scroll event, so this is the
    // reliable signal for the second upward gesture that reveals contacts.
    list.addEventListener('wheel', onSidebarWheel, { passive: true, capture: true });
    return () => {
      clearAutoCollapseTimer();
      list.removeEventListener('scroll', onSidebarScroll);
      list.removeEventListener('wheel', onSidebarWheel, true);
    };
  }, [
    compact,
    contactsCollapsed,
    hasOtherExpandedSection,
    historySelectionMode,
    isSearching,
    openChatMenuKey,
    openFriendMenuId,
    openProjectMenuId,
    pinnedProjects,
    projectsCollapsed,
    showContactActions,
  ]);
  // The full account history can be much larger than the rendered window.
  // Changing focus, opening a menu or collapsing a section should not rebuild it.
  const visibleRecentChats = useMemo(() => sortConversationsByRecent(chats).filter((chat) => (
    (!tide || !removedTasks.has(String(chat.id))) &&
    (!isHistoryTask(chat) || chat.isGroup || !hiddenHistoryIds.has(String(chat.id)))
  )), [chats, hiddenHistoryIds, tide, removedTasks]);
  const mergedGroups = useMemo(
    () => mergeGroupsWithConversations(groups, chats.filter(chat => chat.isGroup)),
    [groups, chats],
  );
  const pinnedTaskIds = useMemo(
    () => new Set([...pinnedHistoryIds, ...pinnedGroupIds]),
    [pinnedHistoryIds, pinnedGroupIds],
  );
  const projectTasksById = useMemo(() => visibleRecentChats.reduce((result, chat) => {
    const projectId = projectIdFor(chat);
    if (!isHistoryTask(chat) || !projectId) return result;
    const tasks = result.get(projectId) || [];
    tasks.push(chat);
    result.set(projectId, tasks);
    return result;
  }, new Map()), [visibleRecentChats]);
  const filteredProjects = useMemo(() => projects.filter((project) => {
    if (String(project.name || '').toLowerCase().includes(lowerSearch)) return true;
    return (projectTasksById.get(Number(project.id)) || []).some((chat) => chat.name.toLowerCase().includes(lowerSearch));
  }), [projects, lowerSearch, projectTasksById]);
  const projectTaskRowsById = useMemo(() => new Map(filteredProjects.map((project) => {
    const projectId = Number(project.id);
    const projectNameMatches = String(project.name || '').toLowerCase().includes(lowerSearch);
    const projectTasks = sortConversationsWithPins(
      (projectTasksById.get(projectId) || []).filter((chat) => (
        !isSearching || projectNameMatches || chat.name.toLowerCase().includes(lowerSearch)
      )),
      pinnedTaskIds,
    );
    const previewOnly = projectTasks.length > PROJECT_TASK_PREVIEW_LIMIT
      && !isSearching
      && !compact
      && !revealedProjectIds.has(projectId);
    return [projectId, {
      expanded: isSearching ? projectTasks.length > 0 : expandedProjectIds.has(projectId),
      tasks: previewOnly ? projectTasks.slice(0, PROJECT_TASK_PREVIEW_LIMIT) : projectTasks,
      hiddenTaskCount: previewOnly ? projectTasks.length - PROJECT_TASK_PREVIEW_LIMIT : 0,
    }];
  })), [filteredProjects, lowerSearch, projectTasksById, isSearching, pinnedTaskIds,
    compact, revealedProjectIds, expandedProjectIds]);

  const selectableTaskChats = useMemo(() => sortConversationsByRecent([
    ...visibleRecentChats.filter((chat) => !chat.isGroup && isHistoryTask(chat)),
    ...mergedGroups.filter(chat => isHistoryTask(chat) && (!tide || !removedTasks.has(String(chat.id)))),
  ]), [visibleRecentChats, mergedGroups, tide, removedTasks]);
  useEffect(() => {
    if (onCompletedCount && conversationsLoaded && !conversationsError) {
      const tasks = selectableTaskChats.filter(chat => chat.taskStatus?.state === 'completed')
        .map(chat => ({ id: chat.id, name: chat.name, at: taskStatusUpdatedMs(chat.taskStatus) }));
      onCompletedCount(tasks);
    }
  }, [selectableTaskChats, conversationsLoaded, conversationsError, onCompletedCount]);
  const compactChats = selectableTaskChats.slice(0, 12);
  const taskActivity = useMemo(() => selectableTaskChats.flatMap(chat => {
    const status = resolvedSidebarTaskStatus(chat);
    return status ? [{ chat, status, expires: taskStatusExpiresMs(status) }] : [];
  }), [selectableTaskChats]);
  const { sortedConversationChats, availableProjectTasks } = useMemo(() => {
    const available = selectableTaskChats.filter(chat => !projectIdFor(chat));
    const matches = lowerSearch
      ? available.filter(chat => chat.name.toLowerCase().includes(lowerSearch))
      : available;
    const pinnedGroups = new Set(matches.filter(chat => chat.isGroup && pinnedGroupIds.has(String(chat.id)))
      .map(chat => String(chat.id)));
    const pins = new Set([...pinnedHistoryIds, ...pinnedGroups]);
    const sortedConversationChats = sortConversationsWithPins(matches, pins);
    return {
      sortedConversationChats,
      availableProjectTasks: lowerSearch ? sortConversationsWithPins(available, pins) : sortedConversationChats,
    };
  }, [selectableTaskChats, lowerSearch, pinnedHistoryIds, pinnedGroupIds]);
  // Searching must reach every task, so it renders the whole list.
  const { visible: conversationChats, hiddenCount: hiddenConversationCount } = isSearching || compact
    ? { visible: sortedConversationChats, hiddenCount: 0 }
    : conversationChatWindow(sortedConversationChats, chatRenderLimit, activeTopic);
  const agentById = useMemo(() => {
    const byId = new Map();
    agents.forEach((agent) => {
      [agent?.id, agent?.uid].filter(Boolean).forEach((agentId) => {
        byId.set(String(agentId), agent);
      });
    });
    return byId;
  }, [agents]);
  const { friendContacts, contactItems } = useMemo(() => {
    const filteredFriends = friends.filter(f => userSearchText(f).includes(lowerSearch));
    const filteredAgents = agents.filter(a => userSearchText(a).includes(lowerSearch));
    const friendChats = visibleRecentChats.filter(chat => !chat.isGroup && !chat.isBot && chat.name.toLowerCase().includes(lowerSearch));
    const friendContactMap = new Map();
    filteredFriends
      .filter((friend) => {
        const friendId = friend?.id || friend?.uid;
        return !isBotContact(friend) && !agentById.has(String(friendId || ''));
      })
      .forEach((friend) => {
        const chat = friendToConversation(user?.uid, friend);
        friendContactMap.set(String(chat.friendId), { ...chat, contact: friend });
      });
    friendChats.forEach((chat) => {
      const key = String(chat.friendId || '');
      if (!key || agentById.has(key)) return;
      const existing = friendContactMap.get(key);
      friendContactMap.set(key, { ...existing, ...chat, contact: existing?.contact || null });
    });
    const friendContacts = [...friendContactMap.values()];
    const lastTaskByAgent = new Map();
    for (const chat of sortedConversationChats) {
      if (chat.isGroup || !chat.friendId) continue;
      const key = String(chat.friendId);
      lastTaskByAgent.set(key, Math.max(lastTaskByAgent.get(key) || 0, conversationSortTime(chat)));
    }
    const contactItems = [
      ...friendContacts.map((chat) => ({ kind: 'friend', name: chat.name, recentMs: conversationSortTime(chat), pinned: false, item: chat })),
      ...filteredAgents.map((agent) => ({
        kind: 'agent',
        name: agent.display_name || agent.username || '',
        recentMs: lastTaskByAgent.get(String(agent.uid || agent.id || '')) || 0,
        pinned: false,
        item: agent,
      })),
    ].sort((left, right) => (
      Number(left.kind === 'agent') - Number(right.kind === 'agent')
      || Number(right.pinned) - Number(left.pinned)
      || (right.recentMs || 0) - (left.recentMs || 0)
      || left.name.localeCompare(right.name, 'zh-CN')
    ));
    return { friendContacts, contactItems };
  }, [friends, agents, visibleRecentChats, lowerSearch, agentById, user?.uid, sortedConversationChats]);
  const hasUnreadFriendMessages = friendContacts.some((chat) => unreadFriendTopicIds.has(chat.id));
  const hasSearchResults = conversationChats.length > 0 || contactItems.length > 0 || filteredProjects.length > 0;
  const selectableTaskById = useMemo(
    () => new Map(selectableTaskChats.map((chat) => [String(chat.id), chat])),
    [selectableTaskChats],
  );
  const taskSelectionScopeChats = useMemo(() => {
    if (!historySelectionMode) return [];
    const taskSelectionScopeById = new Map();
    const addTaskSelectionScope = (chat) => {
      const topicId = String(chat?.id || '').trim();
      const selectable = selectableTaskById.get(topicId);
      if (!topicId || !selectable) return;
      taskSelectionScopeById.set(topicId, selectable);
    };

    if (isSearching) {
      sortedConversationChats.forEach(addTaskSelectionScope);
      filteredProjects.forEach((project) => {
        const projectNameMatches = String(project.name || '').toLowerCase().includes(lowerSearch);
        (projectTasksById.get(Number(project.id)) || []).forEach((chat) => {
          if (projectNameMatches || chat.name.toLowerCase().includes(lowerSearch)) {
            addTaskSelectionScope(chat);
          }
        });
      });
    } else {
      selectableTaskChats.forEach(addTaskSelectionScope);
    }

    return sortConversationsByRecent(Array.from(taskSelectionScopeById.values()));
  }, [historySelectionMode, selectableTaskById, isSearching, sortedConversationChats, filteredProjects,
    lowerSearch, projectTasksById, selectableTaskChats]);
  const taskSelectionOrderChats = historySelectionMode ? [
    ...(isSearching || !collapsed.conversations ? conversationChats : []),
    ...(isSearching || !projectsCollapsed
      ? filteredProjects.flatMap((project) => {
        const projectRows = projectTaskRowsById.get(Number(project.id));
        return projectRows?.expanded ? projectRows.tasks : [];
      })
      : []),
  ] : [];
  const selectedHistoryTasks = Array.from(selectedHistoryTopicIds)
    .map((topicId) => selectableTaskById.get(String(topicId)))
    .filter(Boolean);
  const selectedProjectTaskCount = selectedHistoryTasks.filter((chat) => projectIdFor(chat) > 0).length;
  const selectedMutedTasks = selectedHistoryTasks.filter((chat) => Boolean(chat.notificationsMuted));
  const selectedUnmutedTasks = selectedHistoryTasks.filter((chat) => !chat.notificationsMuted);
  const canDeleteSelectedHistoryTask = (chat) => (
    !chat.isGroup || groupOwnerById.get(String(chat.groupId)) === String(user.uid)
  );
  const selectedDeletableTasks = selectedHistoryTasks.filter(canDeleteSelectedHistoryTask);
  const selectedUndeletableTaskCount = selectedHistoryTasks.length - selectedDeletableTasks.length;
  const selectionScopeFullySelected = taskSelectionScopeChats.length > 0
    && taskSelectionScopeChats.every((chat) => selectedHistoryTopicIds.has(String(chat.id)));

  useEffect(() => {
    const validTopicIds = new Set(selectableTaskChats.map((chat) => String(chat.id)));
    setSelectedHistoryTopicIds((previous) => {
      const next = new Set([...previous].filter((topicId) => validTopicIds.has(String(topicId))));
      return next.size === previous.size ? previous : next;
    });
  }, [chats, groups, hiddenHistoryIds, removedTasks, tide]);

  useEffect(() => {
    if (!historySelectionMode) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (batchAction) return;
      // Let the currently open batch menu consume Escape first. The next
      // Escape exits selection mode, matching the sidebar's other menus.
      if (showBatchProjectActions || showBatchNotificationActions) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      event.preventDefault();
      setHistorySelectionMode(false);
      setSelectedHistoryTopicIds(new Set());
      setShowBatchProjectActions(false);
      setShowBatchNotificationActions(false);
      lastHistorySelectionTopicIdRef.current = '';
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [batchAction, historySelectionMode, showBatchNotificationActions, showBatchProjectActions]);

  useEffect(() => () => {
    if (compactHistoryCloseTimerRef.current) clearTimeout(compactHistoryCloseTimerRef.current);
  }, []);

  const openCompactHistory = (trigger) => {
    if (compactHistoryCloseTimerRef.current) clearTimeout(compactHistoryCloseTimerRef.current);
    setCompactHistoryTooltip(null);
    const rect = trigger.getBoundingClientRect();
    const viewportGutter = 8;
    const width = Math.min(232, Math.max(0, window.innerWidth - viewportGutter * 2));
    const estimatedHeight = Math.min(420, Math.max(76, compactChats.length * 40 + 48));
    setCompactHistoryPanel({
      left: Math.max(
        viewportGutter,
        Math.min(rect.right + 8, window.innerWidth - width - viewportGutter),
      ),
      top: Math.min(Math.max(8, rect.top), Math.max(8, window.innerHeight - estimatedHeight - 8)),
      width,
    });
  };

  const scheduleCompactHistoryClose = () => {
    if (compactHistoryCloseTimerRef.current) clearTimeout(compactHistoryCloseTimerRef.current);
    setCompactHistoryTooltip(null);
    compactHistoryCloseTimerRef.current = setTimeout(() => setCompactHistoryPanel(null), 120);
  };

  const showCompactHistoryTooltip = (event, chat) => {
    const label = event.currentTarget.querySelector('.cc-compact-history-label');
    if (!label || label.scrollWidth <= label.clientWidth + 1) {
      setCompactHistoryTooltip(null);
      return;
    }

    const rect = event.currentTarget.getBoundingClientRect();
    const viewportGutter = 8;
    const tooltipGap = 8;
    const availableRight = window.innerWidth - rect.right - tooltipGap - viewportGutter;
    const placeRight = availableRight >= 180;
    setCompactHistoryTooltip({
      topicId: chat.id,
      name: chat.name,
      style: placeRight ? {
        left: rect.right + tooltipGap,
        top: Math.min(window.innerHeight - 24, Math.max(24, rect.top + rect.height / 2)),
        maxWidth: Math.min(320, availableRight),
      } : {
        left: viewportGutter,
        top: Math.min(window.innerHeight - 24, rect.bottom + tooltipGap),
        maxWidth: Math.max(0, window.innerWidth - viewportGutter * 2),
        transform: 'none',
      },
    });
  };

  const selectConversation = (chat) => {
    rememberDismissedTaskStatus(chat.id, chat.taskStatus);
    setUnreadFriendTopicIds((previous) => removeSetValue(previous, chat.id));
    onSelectTopic({
      topicId: chat.id,
      name: chat.name,
      isGroup: chat.isGroup,
      groupId: chat.groupId,
      avatar_url: chat.avatar_url,
      friendId: chat.friendId,
      isBot: Boolean(chat.isBot),
      hasBot: Boolean(chat.hasBot),
      isAgentTask: Boolean(chat.isAgentTask),
      memberCount: Number(chat.memberCount || 0),
    });
  };

  // Use the live sidebar catalogue for navigation. Do not make a second
  // request on Ctrl+K or copy private messages into browser history.
  useLayoutEffect(() => {
    if (!shortcutsRef) return;
    shortcutsRef.current = { uid: user?.uid, tasks: selectableTaskChats, agentById,
      agentIds: chat => agentIdsForTask(chat, agentById), selectConversation, handleSelectAgent };
    return () => { shortcutsRef.current = null; };
  });

  const topicPayloadForChat = (chat, isGroup = Boolean(chat?.isGroup)) => ({
    topicId: chat?.id,
    name: chat?.name,
    isGroup,
    groupId: chat?.groupId,
    avatar_url: chat?.avatar_url,
    friendId: chat?.friendId,
    isBot: chat?.isBot,
  });

  const handleOpenMobileLink = (chat, isGroup = Boolean(chat?.isGroup)) => {
    const payload = topicPayloadForChat(chat, isGroup);
    setOpenChatMenuKey('');
    if (onOpenMobileLink) {
      onOpenMobileLink(payload);
      return;
    }
    if (isGroup) {
      setMobileLinkGroup({ groupId: chat.groupId, topicId: chat.id, name: chat.name });
    } else if (chat.friendId) {
      setMobileLinkAgent({ uid: chat.friendId, display_name: chat.name });
    }
  };

  const handleOpenCollaborationManagement = (chat) => {
    setOpenChatMenuKey('');
    if (chat?.isGroup && chat?.groupId) {
      onManageGroup?.(topicPayloadForChat(chat, true));
      return;
    }
    if (!chat?.friendId) {
      feedback.notify({
        tone: 'error',
        title: '暂时无法管理协作',
        message: '没有找到当前任务中的 Agent，请刷新后重试。',
      });
      return;
    }
    setCollaborationUpgradeTask(chat);
  };

  const createCollaborationUpgrade = async (name, memberIds) => {
    const sourceTask = collaborationUpgradeTask;
    if (!sourceTask?.friendId) throw new Error('没有找到当前任务中的 Agent');

    const created = await api.createGroup(name, memberIds);
    const groupId = created?.group?.id || created?.group_id;
    const topicId = created?.topic || created?.topic_id || (groupId ? `grp_${groupId}` : '');
    if (!groupId || !topicId) throw new Error('协作任务创建失败，请稍后重试');

    const rollbackCreatedGroup = async ({ removeProjectAssignment = false } = {}) => {
      if (removeProjectAssignment) {
        try {
          await api.removeProjectTopic(topicId);
        } catch (rollbackError) {
          console.warn('Failed to roll back collaboration project assignment:', rollbackError);
        }
      }
      try {
        await api.disbandGroup(groupId);
      } catch (rollbackError) {
        console.warn('Failed to roll back collaboration upgrade:', rollbackError);
      }
    };

    const expectedMemberIds = new Set(
      memberIds
        .map((memberId) => numericUid(memberId))
        .filter((memberId) => memberId > 0 && memberId !== numericUid(user?.uid)),
    );
    const createdGroup = created?.group || created;
    const createdMemberCount = Number(createdGroup?.member_count || created?.member_count || 0);
    const createdAgentIds = new Set(
      normalizedEntityIds(createdGroup?.agent_ids || created?.agent_ids).map(String),
    );
    const sourceAgentId = String(numericUid(sourceTask.friendId));
    const hasAllMembers = createdMemberCount >= expectedMemberIds.size + 1;
    const hasSourceAgent = createdAgentIds.has(sourceAgentId);
    if (!hasAllMembers || !hasSourceAgent) {
      await rollbackCreatedGroup();
      throw new Error('部分协作成员添加失败，原任务未作修改，请重试');
    }

    const projectId = projectIdFor(sourceTask);
    if (projectId > 0) {
      let assignedNewTopic = false;
      try {
        await api.assignProjectTopic(projectId, topicId);
        assignedNewTopic = true;
        await api.removeProjectTopic(sourceTask.id);
      } catch (error) {
        await rollbackCreatedGroup({ removeProjectAssignment: assignedNewTopic });
        throw error;
      }
    }

    return created;
  };

  const handleCollaborationUpgradeCreated = (created) => {
    const sourceTask = collaborationUpgradeTask;
    const group = normalizeCreatedGroup(created);
    if (!sourceTask || !group) return;

    const topicId = created.topic || created.topic_id || `grp_${group.id}`;
    hideHistoryTask(sourceTask.id);
    handleGroupCreated(created);
    onSelectTopic({
      topicId,
      name: group.name,
      isGroup: true,
      groupId: group.id,
      avatar_url: group.avatar_url,
      hasBot: Boolean(group.has_bot),
      isAgentTask: Boolean(group.is_agent_task || group.kind === 'agent_task'),
      memberCount: Number(group.member_count || 0),
    });
    setCollaborationUpgradeTask(null);
    window.dispatchEvent(new Event('cc:data-changed'));
    feedback.notify({ tone: 'success', message: '已升级为协作任务' });
  };

  const closeProjectDialog = () => {
    if (projectWrite.current) return;
    setCreatedProject(null);
    setProjectPickerTask(null);
    setShowCreateProject(false);
    setNewProjectName('');
  };

  const handleOpenProjectPicker = (chat) => {
    setOpenChatMenuKey('');
    setProjectPickerTask(chat);
    setShowCreateProject(false);
  };

  const handleCreateTaskInProject = (project) => {
    setOpenProjectMenuId(null);
    openNewTaskDialog(project);
  };

  const handleOpenProjectTaskPicker = (project) => {
    setOpenProjectMenuId(null);
    setSelectedProjectTaskIds(new Set());
    setTaskPickerProject(project);
  };

  const closeProjectTaskPicker = () => {
    setTaskPickerProject(null);
    setSelectedProjectTaskIds(new Set());
  };

  const toggleProjectTaskSelection = (topicId) => {
    if (!topicId || projectActionTopicId) return;
    const key = String(topicId);
    setSelectedProjectTaskIds((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const expandProject = (projectId) => {
    const normalizedProjectId = Number(projectId);
    if (!normalizedProjectId) return;
    setExpandedProjectIds((previous) => {
      if (previous.has(normalizedProjectId)) return previous;
      const next = new Set(previous);
      next.add(normalizedProjectId);
      return next;
    });
  };

  const toggleProjectExpansion = (projectId) => {
    const normalizedProjectId = Number(projectId);
    if (!normalizedProjectId) return;
    const collapsing = expandedProjectIds.has(normalizedProjectId);
    setExpandedProjectIds((previous) => {
      const next = new Set(previous);
      if (next.has(normalizedProjectId)) next.delete(normalizedProjectId);
      else next.add(normalizedProjectId);
      return next;
    });
    // Closing the folder forgets its "展开显示" state so reopening it starts from
    // the compact preview again.
    if (collapsing) {
      setRevealedProjectIds((previous) => {
        if (!previous.has(normalizedProjectId)) return previous;
        const next = new Set(previous);
        next.delete(normalizedProjectId);
        return next;
      });
    }
  };

  const revealProjectTasks = (projectId) => {
    const normalizedProjectId = Number(projectId);
    if (!normalizedProjectId) return;
    setRevealedProjectIds((previous) => {
      if (previous.has(normalizedProjectId)) return previous;
      const next = new Set(previous);
      next.add(normalizedProjectId);
      return next;
    });
  };

  const handleAddTasksToProject = async () => {
    if (!taskPickerProject?.id || selectedProjectTaskIds.size === 0) return;
    const project = taskPickerProject;
    const selectedTasks = availableProjectTasks.filter((chat) => (
      selectedProjectTaskIds.has(String(chat.id))
    ));
    if (selectedTasks.length === 0) return;

    setProjectActionTopicId('project-task-batch');
    try {
      const failedTaskIds = [];
      let completedCount = 0;

      for (const chat of selectedTasks) {
        try {
          await api.assignProjectTopic(project.id, chat.id);
          completedCount += 1;
        } catch {
          failedTaskIds.push(String(chat.id));
        }
      }

      if (completedCount > 0) {
        expandProject(project.id);
        await loadAll();
        window.dispatchEvent(new Event('cc:data-changed'));
      }

      if (failedTaskIds.length > 0) {
        setSelectedProjectTaskIds(new Set(failedTaskIds));
        feedback.notify({
          tone: 'warning',
          title: '部分任务未添加',
          message: `${failedTaskIds.length} 个任务添加失败，请重试`,
        });
        return;
      }

      closeProjectTaskPicker();
      feedback.notify({ tone: 'success', message: `已添加 ${completedCount} 个任务` });
    } catch (err) {
      feedback.notify({ tone: 'error', title: '添加失败', message: err.message || '添加任务失败' });
    } finally {
      setProjectActionTopicId('');
    }
  };

  const handleAssignProject = async (project, chat = projectPickerTask) => {
    if (!chat || !project?.id) return;
    setProjectActionTopicId(chat.id);
    try {
      await api.assignProjectTopic(project.id, chat.id);
      expandProject(project.id);
      await loadAll();
      closeProjectDialog();
      window.dispatchEvent(new Event('cc:data-changed'));
      feedback.notify({ tone: 'success', message: `已加入项目“${project.name}”` });
    } catch (err) {
      feedback.notify({ tone: 'error', title: '加入项目失败', message: err.message || '请稍后重试' });
    } finally {
      setProjectActionTopicId('');
    }
  };

  const handleRemoveFromProject = async (chat = projectPickerTask) => {
    if (!chat?.id) return;
    setOpenChatMenuKey('');
    setProjectActionTopicId(chat.id);
    try {
      await api.removeProjectTopic(chat.id);
      await loadAll();
      closeProjectDialog();
      window.dispatchEvent(new Event('cc:data-changed'));
      feedback.notify({ tone: 'success', message: '已移出项目' });
    } catch (err) {
      feedback.notify({ tone: 'error', title: '移出项目失败', message: err.message || '请稍后重试' });
    } finally {
      setProjectActionTopicId('');
    }
  };

  const escapeDialog = close => tide ? event => {
    if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing) {
      event.stopPropagation();
      close();
    }
  } : undefined;

  const submitProjectOnEnter = (event, submit) => {
    if (event.key !== 'Enter' || event.repeat || event.nativeEvent?.isComposing
      || event.isComposing || event.keyCode === 229 || event.nativeEvent?.keyCode === 229) return;
    event.preventDefault();
    void submit();
  };

  const handleCreateProject = async () => {
    const name = newProjectName.trim();
    if (!name || projectWrite.current) return;
    projectWrite.current = true;
    const pendingTask = projectPickerTask;
    setProjectActionTopicId(pendingTask?.id || 'create-project');
    let project = createdProject;
    try {
      if (!project) {
        const res = await api.createProject(name);
        project = res.project;
        if (!project?.id) throw new Error('未收到项目编号，请先查看项目列表。');
        projectRead.current += 1;
        setProjectStatus('ready');
        setProjects(previous => [project, ...previous.filter(item => item.id !== project.id)]);
        if (pendingTask) setCreatedProject(project);
      }
      if (pendingTask) {
        await api.assignProjectTopic(project.id, pendingTask.id);
        expandProject(project.id);
      }
      projectWrite.current = false;
      closeProjectDialog();
      window.dispatchEvent(new Event('cc:data-changed'));
      feedback.notify({ tone: 'success', message: '项目“' + name + '”已创建' });
    } catch (err) {
      if (!project?.id) feedback.notify({ tone: 'error', title: '创建项目失败', message: err.message || '请稍后重试' });
    } finally {
      projectWrite.current = false;
      setProjectActionTopicId('');
    }
  };

  const openProjectRename = (project) => {
    setOpenProjectMenuId(null);
    setEditingProject(project);
    setProjectNameDraft(String(project?.name || ''));
  };

  const closeProjectRename = () => {
    if (projectActionId) return;
    setEditingProject(null);
    setProjectNameDraft('');
  };

  const handleRenameProject = async () => {
    const projectId = Number(editingProject?.id);
    const name = projectNameDraft.trim();
    if (!projectId || !name || name === editingProject.name?.trim() || projectWrite.current) return;
    projectWrite.current = true;
    setProjectActionId(projectId);
    try {
      await api.renameProject(projectId, name);
      await loadAll();
      setEditingProject(null);
      setProjectNameDraft('');
      window.dispatchEvent(new Event('cc:data-changed'));
      feedback.notify({ tone: 'success', message: '项目名称已更新' });
    } catch (err) {
      feedback.notify({ tone: 'error', title: '更改名称失败', message: err.message || '更改项目名称失败' });
    } finally {
      projectWrite.current = false;
      setProjectActionId(null);
    }
  };

  const handleDeleteProject = async (project) => {
    const projectId = Number(project?.id);
    if (!projectId) return;
    setOpenProjectMenuId(null);
    const confirmed = await feedback.confirm({
      title: `删除项目“${project.name}”？`,
      message: '项目中的任务会保留，并回到任务列表。',
      confirmLabel: '删除项目',
      tone: 'danger',
    });
    if (!confirmed) return;
    setProjectActionId(projectId);
    try {
      await api.deleteProject(projectId);
      setExpandedProjectIds((previous) => {
        if (!previous.has(projectId)) return previous;
        const next = new Set(previous);
        next.delete(projectId);
        return next;
      });
      await loadAll();
      window.dispatchEvent(new Event('cc:data-changed'));
      feedback.notify({ tone: 'success', message: '项目已删除，任务已回到任务列表' });
    } catch (err) {
      feedback.notify({ tone: 'error', title: '删除项目失败', message: err.message || '请稍后重试' });
    } finally {
      setProjectActionId(null);
    }
  };

  const handleDeleteHistoryTask = async (chat) => {
    const actionLabel = onDeleteHistoryTask ? '删除任务' : '从列表移除';
    const confirmed = await feedback.confirm({
      title: onDeleteHistoryTask ? `删除任务“${chat.name}”？` : `从列表移除“${chat.name}”？`,
      message: onDeleteHistoryTask
        ? '删除后无法在任务列表中继续访问该任务，但不会删除关联的 AI 员工或云托管实例。'
        : '此操作只影响当前浏览器，不会删除历史消息、AI 员工或云托管实例。',
      confirmLabel: actionLabel,
      tone: 'danger',
    });
    if (!confirmed) return;

    setOpenChatMenuKey('');
    setDeletingTopicId(chat.id);
    try {
      if (onDeleteHistoryTask) {
        await onDeleteHistoryTask(topicPayloadForChat(chat));
      }
      hideHistoryTask(chat.id);
      if (activeTopic === chat.id) onSelectTopic(null);
      if (onDeleteHistoryTask) await loadAll();
      window.dispatchEvent(new Event('cc:data-changed'));
      feedback.notify({ tone: 'success', message: `${actionLabel}成功` });
    } catch (err) {
      feedback.notify({ tone: 'error', title: `${actionLabel}失败`, message: err.message || '请稍后重试' });
    } finally {
      setDeletingTopicId('');
    }
  };

  const startRenamingHistoryTask = (chat) => {
    setOpenChatMenuKey('');
    setEditingHistoryTopicId(chat.id);
    setHistoryNameDraft(chat.name);
  };

  const cancelRenamingHistoryTask = () => {
    if (renamingTopicId) return;
    setEditingHistoryTopicId('');
    setHistoryNameDraft('');
  };

  const handleRenameHistoryTask = async (event, chat) => {
    event.preventDefault();
    event.stopPropagation();
    const nextName = historyNameDraft.trim();
    if (!nextName || nextName === chat.name) {
      cancelRenamingHistoryTask();
      return;
    }

    setRenamingTopicId(chat.id);
    try {
      if (chat.isGroup && chat.groupId) {
        await api.updateGroup(chat.groupId, nextName, chat.avatar_url || '');
      } else {
        await api.updateConversationTitle(chat.id, nextName);
      }
      setChats((prev) => prev.map((item) => item.id === chat.id ? { ...item, name: nextName } : item));
      if (activeTopic === chat.id) {
        onSelectTopic({ ...topicPayloadForChat(chat), name: nextName });
      }
      setEditingHistoryTopicId('');
      setHistoryNameDraft('');
      window.dispatchEvent(new Event('cc:data-changed'));
      feedback.notify({ tone: 'success', message: '任务名称已更新' });
    } catch (err) {
      feedback.notify({ tone: 'error', title: '修改名称失败', message: err.message || '修改任务名称失败' });
    } finally {
      setRenamingTopicId('');
    }
  };

  const toggleConversationNotifications = async (chat) => {
    const topicId = String(chat?.id || '').trim();
    if (!topicId || notificationPreferenceTopicId) return;

    const muted = !Boolean(chat.notificationsMuted);
    setOpenChatMenuKey('');
    setOpenFriendMenuId('');
    setNotificationPreferenceTopicId(topicId);
    try {
      const response = await api.setConversationNotificationsMuted(topicId, muted);
      const savedMuted = typeof response?.notifications_muted === 'boolean'
        ? response.notifications_muted
        : muted;
      setChats((previous) => previous.map((item) => (
        item.id === topicId ? { ...item, notificationsMuted: savedMuted } : item
      )));
      feedback.notify({
        tone: 'success',
        message: savedMuted ? '已静音此会话' : '已开启此会话通知',
      });
    } catch (err) {
      feedback.notify({
        tone: 'error',
        title: muted ? '静音失败' : '开启通知失败',
        message: err.message || '请稍后重试',
      });
    } finally {
      setNotificationPreferenceTopicId('');
    }
  };

  const enterHistorySelectionMode = () => {
    if (compact) return;
    setCollapsed((previous) => {
      if (!previous.conversations) return previous;
      const next = { ...previous, conversations: false };
      saveCollapsedSections(user?.uid, next);
      return next;
    });
    setOpenFriendMenuId('');
    setOpenChatMenuKey('');
    setOpenProjectMenuId(null);
    setShowBatchProjectActions(false);
    setShowBatchNotificationActions(false);
    setHistorySelectionMode(true);
  };

  const exitHistorySelectionMode = () => {
    if (batchAction) return;
    setHistorySelectionMode(false);
    setSelectedHistoryTopicIds(new Set());
    setShowBatchProjectActions(false);
    setShowBatchNotificationActions(false);
    setShowBatchProjectPicker(false);
    lastHistorySelectionTopicIdRef.current = '';
  };

  const toggleHistoryTaskSelection = (chat, event) => {
    const topicId = String(chat?.id || '').trim();
    if (!topicId || batchAction || !selectableTaskById.has(topicId)) return;

    const previousTopicId = lastHistorySelectionTopicIdRef.current;
    if (event?.shiftKey && previousTopicId && previousTopicId !== topicId) {
      const scopeTopicIds = taskSelectionOrderChats.map((task) => String(task.id));
      const start = scopeTopicIds.indexOf(previousTopicId);
      const end = scopeTopicIds.indexOf(topicId);
      if (start >= 0 && end >= 0) {
        const [from, to] = start < end ? [start, end] : [end, start];
        setSelectedHistoryTopicIds((previous) => {
          const next = new Set(previous);
          scopeTopicIds.slice(from, to + 1).forEach((id) => next.add(id));
          return next;
        });
        lastHistorySelectionTopicIdRef.current = topicId;
        return;
      }
    }

    setSelectedHistoryTopicIds((previous) => {
      const next = new Set(previous);
      if (next.has(topicId)) next.delete(topicId);
      else next.add(topicId);
      return next;
    });
    lastHistorySelectionTopicIdRef.current = topicId;
  };

  const toggleTaskSelectionScope = () => {
    if (batchAction || taskSelectionScopeChats.length === 0) return;
    setSelectedHistoryTopicIds((previous) => {
      if (selectionScopeFullySelected) return new Set();
      const next = new Set(previous);
      taskSelectionScopeChats.forEach((chat) => next.add(String(chat.id)));
      return next;
    });
  };

  const clearCompletedBatchSelections = (topicIds) => {
    const completed = new Set(topicIds.map((topicId) => String(topicId)));
    if (completed.size === 0) return;
    setSelectedHistoryTopicIds((previous) => {
      const next = new Set([...previous].filter((topicId) => !completed.has(String(topicId))));
      return next.size === previous.size ? previous : next;
    });
  };

  const runHistoryBatchOperation = async ({
    action,
    tasks,
    operation,
    onCompleted,
    onPartialFailure,
    onSuccess,
  }) => {
    if (!tasks?.length || batchAction) return;

    setBatchAction(action);
    const completedTopicIds = [];
    const failedTopicIds = [];
    try {
      for (const chat of tasks) {
        try {
          await operation(chat);
          completedTopicIds.push(String(chat.id));
        } catch {
          failedTopicIds.push(String(chat.id));
        }
      }

      if (completedTopicIds.length > 0) {
        clearCompletedBatchSelections(completedTopicIds);
        await onCompleted?.(completedTopicIds);
        window.dispatchEvent(new Event('cc:data-changed'));
      }

      if (failedTopicIds.length > 0) {
        onPartialFailure?.(failedTopicIds);
      } else {
        onSuccess?.(completedTopicIds);
      }
    } finally {
      setBatchAction('');
    }
  };

  const handleBatchConversationNotifications = async (muted) => {
    const tasks = (muted ? selectedUnmutedTasks : selectedMutedTasks);
    await runHistoryBatchOperation({
      action: muted ? 'mute' : 'unmute',
      tasks,
      operation: (chat) => api.setConversationNotificationsMuted(chat.id, muted),
      onCompleted: (completedTopicIds) => {
        const completed = new Set(completedTopicIds);
        setChats((previous) => previous.map((chat) => (
          completed.has(String(chat.id)) ? { ...chat, notificationsMuted: muted } : chat
        )));
      },
      onPartialFailure: (failedTopicIds) => {
        feedback.notify({
          tone: 'warning',
          title: t(muted ? 'sidebar_batch_partial_mute' : 'sidebar_batch_partial_unmute'),
          message: t('sidebar_batch_failed_retry', { count: failedTopicIds.length }),
        });
      },
      onSuccess: (completedTopicIds) => {
        feedback.notify({
          tone: 'success',
          message: t(
            muted ? 'sidebar_batch_muted_success' : 'sidebar_batch_unmuted_success',
            { count: completedTopicIds.length },
          ),
        });
      },
    });
  };

  const handleBatchAssignProject = async (project) => {
    const projectId = Number(project?.id);
    if (!projectId || selectedHistoryTasks.length === 0 || batchAction) return;

    const tasks = selectedHistoryTasks.filter((chat) => projectIdFor(chat) !== projectId);
    if (tasks.length === 0) {
      feedback.notify({
        tone: 'info',
        message: t('sidebar_batch_already_in_project', { project: project.name }),
      });
      return;
    }

    await runHistoryBatchOperation({
      action: 'project',
      tasks,
      operation: (chat) => api.assignProjectTopic(projectId, chat.id),
      onCompleted: async (completedTopicIds) => {
        expandProject(projectId);
        await loadAll();
        return completedTopicIds;
      },
      onPartialFailure: (failedTopicIds) => {
        feedback.notify({
          tone: 'warning',
          title: t('sidebar_batch_partial_move'),
          message: t('sidebar_batch_failed_retry', { count: failedTopicIds.length }),
        });
      },
      onSuccess: (completedTopicIds) => {
        setShowBatchProjectPicker(false);
        feedback.notify({
          tone: 'success',
          message: t('sidebar_batch_move_success', {
            count: completedTopicIds.length,
            project: project.name,
          }),
        });
      },
    });
  };

  const handleBatchRemoveFromProject = async () => {
    const tasks = selectedHistoryTasks.filter((chat) => projectIdFor(chat) > 0);
    if (tasks.length === 0 || batchAction) return;

    setShowBatchProjectActions(false);
    await runHistoryBatchOperation({
      action: 'project-remove',
      tasks,
      operation: (chat) => api.removeProjectTopic(chat.id),
      onCompleted: () => loadAll(),
      onPartialFailure: (failedTopicIds) => {
        feedback.notify({
          tone: 'warning',
          title: t('sidebar_batch_partial_remove'),
          message: t('sidebar_batch_failed_retry', { count: failedTopicIds.length }),
        });
      },
      onSuccess: (completedTopicIds) => {
        feedback.notify({
          tone: 'success',
          message: t('sidebar_batch_remove_success', { count: completedTopicIds.length }),
        });
      },
    });
  };

  const handleBatchDeleteHistoryTasks = async () => {
    if (selectedDeletableTasks.length === 0 || batchAction) return;

    const localTasks = selectedDeletableTasks.filter((chat) => !chat.isGroup);
    const groupTasks = selectedDeletableTasks.filter((chat) => chat.isGroup);
    const messages = [];
    if (localTasks.length > 0) {
      messages.push(onDeleteHistoryTask
        ? t('sidebar_batch_delete_local', { count: localTasks.length })
        : t('sidebar_batch_remove_local', { count: localTasks.length }));
    }
    if (groupTasks.length > 0) {
      messages.push(t('sidebar_batch_delete_collaboration', { count: groupTasks.length }));
    }
    if (selectedUndeletableTaskCount > 0) {
      messages.push(t('sidebar_batch_delete_unauthorized', { count: selectedUndeletableTaskCount }));
    }

    const confirmed = await feedback.confirm({
      title: t('sidebar_batch_delete_confirm_title'),
      message: messages.join(' '),
      confirmLabel: t('sidebar_batch_delete_confirm'),
      tone: 'danger',
    });
    if (!confirmed) return;

    await runHistoryBatchOperation({
      action: 'delete',
      tasks: selectedDeletableTasks,
      operation: async (chat) => {
        if (chat.isGroup) {
          await api.disbandGroup(chat.groupId);
        } else {
          if (onDeleteHistoryTask) {
            await onDeleteHistoryTask(topicPayloadForChat(chat));
          }
          hideHistoryTask(chat.id);
        }
        if (activeTopic === chat.id) onSelectTopic(null);
      },
      onCompleted: () => loadAll(),
      onPartialFailure: (failedTopicIds) => {
        feedback.notify({
          tone: 'warning',
          title: t('sidebar_batch_partial_delete'),
          message: t('sidebar_batch_failed_retry', { count: failedTopicIds.length }),
        });
      },
      onSuccess: (completedTopicIds) => {
        feedback.notify({
          tone: 'success',
          message: t('sidebar_batch_delete_success', { count: completedTopicIds.length }),
        });
      },
    });
  };

  const renderConversationNotificationMenuItem = (chat) => {
    const muted = Boolean(chat.notificationsMuted);
    const label = muted ? '开启此会话通知' : '静音此会话';
    return (
      <button
        type="button"
        role="menuitem"
        aria-label={`${label} ${chat.name}`}
        disabled={notificationPreferenceTopicId === chat.id}
        onClick={() => toggleConversationNotifications(chat)}
      >
        {muted ? <Bell size={14} /> : <BellOff size={14} />}
        <span>{label}</span>
      </button>
    );
  };

  const renderConversationMutedIndicator = (chat) => {
    if (!chat.notificationsMuted) return null;
    return (
      <span className="cc-conversation-muted-indicator" role="img" aria-label={`${chat.name} 已静音`}>
        <BellOff size={13} aria-hidden="true" />
      </span>
    );
  };

  // The sidebar intentionally omits conversation-copy and provenance entries.
  // Message-level copying and its shared status/API handling remain available.
  const renderTaskCopy = (chat, fallback = null, kindLabel = '') => (
    <div className="cc-chat-row-copy">
      {editingHistoryTopicId === chat.id ? (
        <form className="cc-history-rename-form" data-topic-id={chat.id} onSubmit={(event) => handleRenameHistoryTask(event, chat)} onClick={(event) => event.stopPropagation()}>
          <input
            value={historyNameDraft}
            onChange={(event) => setHistoryNameDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                cancelRenamingHistoryTask();
              }
            }}
            aria-label={`修改任务名称 ${chat.name}`}
            maxLength={80}
            autoFocus
            disabled={renamingTopicId === chat.id}
          />
          <button type="submit" aria-label={`保存任务名称 ${chat.name}`} disabled={!historyNameDraft.trim() || renamingTopicId === chat.id}><Check size={13} /></button>
          <button type="button" aria-label={`取消修改任务名称 ${chat.name}`} onClick={cancelRenamingHistoryTask} disabled={renamingTopicId === chat.id}><X size={13} /></button>
        </form>
      ) : (
        <>
          <span className="cc-chat-row-title">
            <span className="v3-chat-item-label">{chat.name}</span>
            {unsentTopics?.has(chat.id) && <span className="cc-task-unsent">未发送</span>}
            {renderConversationMutedIndicator(chat)}
            {kindLabel && <span className={`cc-item-kind cc-item-kind-${kindLabel === '群聊' || kindLabel === '群组' ? 'group' : kindLabel === '单聊' ? 'direct' : 'agent'}`}>{kindLabel}</span>}
          </span>
          {tide && !projectIdFor(chat) && <small className="tide-time">{displayTimeForChat(chat)}</small>}
          {fallback && <span className="cc-chat-row-preview">{fallback}</span>}
        </>
      )}
    </div>
  );

  const renderConversationMain = (chat, children, selectable = false) => {
    if (selectable && historySelectionMode) return children;
    if (editingHistoryTopicId === chat.id) return <div className="cc-sidebar-row-main">{children}</div>;
    return (
      <button
        type="button"
        className="cc-sidebar-row-main"
        aria-label={`打开 ${chat.name}${unsentTopics?.has(chat.id) ? '，有未发送内容' : ''}`}
        aria-current={activeTopic === chat.id ? 'page' : undefined}
        onClick={(event) => {
          event.stopPropagation();
          selectConversation(chat);
        }}
      >
        {children}
      </button>
    );
  };

  const displayTimeForChat = (chat) => {
    const timestamp = conversationSortTime(chat);
    return timestamp ? formatSidebarTime(timestamp, sidebarTimeNowMs) : chat.time || '';
  };

  const taskStatusForDisplay = (chat) => {
    const status = resolvedSidebarTaskStatus(chat);
    if (pageVisible && activeTopic === chat.id && status?.state === 'completed') return null;
    return visibleTaskStatus(status, dismissedTaskStatuses, chat.id);
  };

  const renderTaskSelectionControl = (chat) => {
    const selected = selectedHistoryTopicIds.has(String(chat.id));
    return (
      <span
        className={`cc-history-selection-control${selected ? ' is-selected' : ''}`}
        aria-hidden="true"
      >
        {selected && <Check size={13} strokeWidth={2.6} aria-hidden="true" />}
      </span>
    );
  };

  const [organizing, setOrganizing] = useState(false);
  const [review,setReview] = useState(null);
  useEffect(() => { setReview(null); }, [user?.uid,tide]);
  const organizeTideTasks = async (offset=0) => {
    if (organizing) return;
    setOrganizing(true);
    try {
      await suggestMoves(offset);
    } catch {
      feedback.notify({tone:'warning', message:'任务整理暂时不可用，请稍后重试。'});
    } finally { setOrganizing(false); }
  };
  const suggestMoves = async (offset) => {
    const revision = getAuthRevision();
    const { modelProjects, suggestProject } = await import('../utils/tide-tasks');
    if (revision !== getAuthRevision()) return;
    const examples = new Map();
    for (const task of selectableTaskChats) {
      const id = Number(projectIdFor(task));
      if (id) examples.set(id, [...(examples.get(id) || []), task.name, task.preview]);
    }
    const rows = [];
    const tasks = sortedConversationChats.slice(offset, offset+30);
    if (!projects.length) {
      setNewProjectName('');
      setShowCreateProject(true);
      return;
    }
    if (!tasks.length) {
      feedback.notify({message:'没有待整理的任务。'});
      return;
    }
    for (let i = 0; i < tasks.length; i += 4) {
      if (revision !== getAuthRevision()) return;
      await Promise.all(tasks.slice(i, i+4).map(async chat => {
        let messages = [];
        try {
          const result = await api.getMessages(chat.id, 12, 0, true, 0, { timeoutMs: 5000 });
          messages = result?.messages || [];
        } catch { /* Fall back to the conversation preview. */ }
        rows.push({chat,messages});
      }));
    }
    if (revision !== getAuthRevision()) return;
    const ownerAgent = taskModelEnabled(user.uid) && agents.find(ownedTaskAgent);
    let matches;
    let fallback = false;
    if (ownerAgent) {
      try {
        matches = await modelProjects(api, ownerAgent, projects, examples, rows,
          () => revision === getAuthRevision() && taskModelEnabled(user.uid));
      } catch {
        fallback = true;
      }
    }
    if (revision !== getAuthRevision()) return;
    const source = new Map((matches || []).map(({chat,project}) => [chat.id,project]));
    const choices = {};
    let localCount = 0;
    for (const {chat,messages} of rows) {
      const suggestion = source.get(chat.id) || suggestProject(chat,projects,messages,examples);
      if (suggestion) {
        choices[chat.id] = String(suggestion.id);
        if (!source.has(chat.id)) localCount++;
      }
    }
    const hint = fallback ? '模型暂不可用，已改用本地匹配' : ownerAgent ? '模型建议 ' + source.size + ' 项' :
      taskModelEnabled(user.uid) ? '未找到可用助手，已用本地匹配' : '本地匹配';
    setReview({revision, tasks, choices, suggestions:choices, offset, more:sortedConversationChats.length > offset+30,
      info: hint + (hint === '本地匹配' ? ' '+localCount+' 项' : localCount ? ' · 本地匹配 '+localCount+' 项' : '') +
        (source.size || localCount ? '，可调整目标项目' : '，请手动选择项目')});
  };

  const applyMoves = async () => {
    if (organizing || !review || review.revision !== getAuthRevision()) return;
    const {revision,choices,tasks} = review;
    setOrganizing(true);
    let moved = 0;
    const remaining = {};
    try {
      for (const {id} of tasks) {
        if (revision !== getAuthRevision()) return;
        if (!choices[id]) continue;
        const project = projects.find(p => String(p.id) === choices[id]);
        const current = selectableTaskById.get(String(id));
        if (!project || !current || projectIdFor(current)) continue;
        try {
          await api.assignProjectTopic(project.id, id);
          if (revision !== getAuthRevision()) return;
          expandProject(project.id);
          moved++;
        } catch { remaining[id] = choices[id]; }
      }
      if (revision !== getAuthRevision()) return;
      const failed = Object.keys(remaining).length;
      setReview(failed ? {...review, failed:true, onlyMoving:false, choices:remaining, tasks:tasks.filter(t=>remaining[t.id]),
        info:failed+' 项移动失败，请检查项目后重试。',more:false} : null);
      if (moved) {
        await loadAll();
        if (revision !== getAuthRevision()) return;
        window.dispatchEvent(new Event('cc:data-changed'));
      }
      if (!failed) feedback.notify({message:moved ? '已整理 '+moved+' 个任务' : '任务或项目已变化，请重新整理。'});
    } catch {
      feedback.notify({tone:'warning',message:'列表刷新失败，请重新加载。'});
    } finally { setOrganizing(false); }
  };
  const moveCount = review ? Object.values(review.choices).filter(Boolean).length : 0;

  const pointer = useTaskPointer(tide && !compact);
  const [draggedTask, setDraggedTask] = useState(null);
  const [dropTarget, setDropTarget] = useState(null);
  const trashRows = tide && showHidden ? [
    ...chats.filter(chat => !chat.isGroup && (removedTasks.has(String(chat.id)) || hiddenHistoryIds.has(String(chat.id)))),
    ...mergedGroups.filter(chat => removedTasks.has(String(chat.id))),
  ] : [];
  const endTaskDrag = () => {
    setDraggedTask(null);
    setDropTarget(null);
  };

  const startTaskDrag = chat => {
    setDraggedTask(chat);
    if (projectsCollapsed && !projectIdFor(chat)) toggleCollapsed('projects');
  };
  const finishTaskDrag = (chat, zone) => {
    endTaskDrag();
    if (zone == null || batchAction) return;
    const tasks = historySelectionMode ? selectedHistoryTasks : [chat];
    if (zone === 'trash') return updateTrash(tasks, true);
    const id = Number(zone);
    const project = projects.find(item => Number(item.id) === id);
    if ((id && !project) || !tasks.some(task => projectIdFor(task) !== id)) return;
    if (historySelectionMode) {
      if (project) handleBatchAssignProject(project);
      else handleBatchRemoveFromProject();
    } else if (project) handleAssignProject(project, chat);
    else handleRemoveFromProject(chat);
  };

  const taskDropProps = (project = null, trash = false) => {
    if (!tide || batchAction) return {};
    const id = trash ? 'trash' : Number(project?.id || 0);
    const zone = { 'data-tide-zone':String(id) };
    if (!draggedTask) return zone;
    const tasks = historySelectionMode ? selectedHistoryTasks : [draggedTask];
    if (!tasks.length || (!trash && !tasks.some(task => projectIdFor(task) !== id))) return {};
    return {
      ...zone,
      'data-tide-drop': dropTarget === id ? 'active' : 'ready',
      onDragOver(event) {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        setDropTarget(id);
      },
      onDragLeave(event) {
        if (!event.currentTarget.contains(event.relatedTarget)) setDropTarget(null);
      },
      onDrop(event) {
        event.preventDefault();
        finishTaskDrag(draggedTask, id);
      },
    };
  };

  const historyTaskSelectionRowProps = (chat, selected) => {
    if (!tide && !historySelectionMode) return {};
    const draggable = tide && !compact && !projectActionTopicId && !editingHistoryTopicId
      && !batchAction && (!historySelectionMode || selected);
    const dragProps = draggable ? {
        draggable: true,
        'data-tide-dragging': draggedTask && (historySelectionMode ? selected : draggedTask.id === chat.id) || undefined,
        onPointerDown(event) {
          pointer.begin(event, {
            label: historySelectionMode ? '已选择 ' + selectedHistoryTasks.length + ' 个任务' : chat.name,
            start: () => startTaskDrag(chat),
            hover: zone => setDropTarget(zone == null ? null : zone === 'trash' ? zone : Number(zone)),
            finish: zone => finishTaskDrag(chat, zone),
          });
        },
        onDragStart(event) {
          if (pointer.pending.current) { event.preventDefault(); return; }
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('application/x-catsco-task', 'move');
          startTaskDrag(chat);
        },
        onDragEnd: endTaskDrag,
      } : {};
    if (!historySelectionMode) return dragProps;
    return {
      ...dragProps,
      role: 'checkbox',
      tabIndex: batchAction ? -1 : 0,
      'aria-checked': selected,
      'aria-disabled': Boolean(batchAction),
      'aria-label': t(
        selected ? 'sidebar_batch_deselect_task' : 'sidebar_batch_select_task',
        { name: chat.name },
      ),
      onKeyDown: (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        toggleHistoryTaskSelection(chat, event);
      },
    };
  };

  const renderTaskLeading = (chat) => (
    historySelectionMode
      ? renderTaskSelectionControl(chat)
      : tide ? null : <TaskAgentIcon chat={chat} agentById={agentById} onlineUsers={onlineUsers} />
  );

  const renderTaskControls = (chat, menuKey, { showPin = false, showTime = false } = {}) => {
    const isPinned = pinnedHistoryIds.has(String(chat.id))
      || (chat.isGroup && pinnedGroupIds.has(String(chat.id)));
    const visibleStatus = taskStatusForDisplay(chat);
    const canDeleteGroup = chat.isGroup
      && groupOwnerById.get(String(chat.groupId)) === String(user.uid);
    const assignedProjectId = projectIdFor(chat);
    const removeLabel = onDeleteHistoryTask ? '删除任务' : '从列表移除';
    const displayTime = displayTimeForChat(chat);
    if (historySelectionMode) {
      return (
        <SidebarRowTrailing className="cc-history-selection-trailing">
          <TaskRowStatusIndicator status={visibleStatus} time={displayTime} showTime={showTime} />
        </SidebarRowTrailing>
      );
    }
    return (
      <>
        <TaskRowTrailing chat={chat} menuKey={menuKey} menuOpen={openChatMenuKey === menuKey}
          isPinned={isPinned} showPin={showPin} showTime={showTime} status={visibleStatus} time={displayTime}
          onPin={togglePinnedTask} onMenu={toggleTaskMenu} />
        {openChatMenuKey === menuKey && (
          <SidebarFloatingMenu
            anchorRef={chatMenuTriggerRef}
            onClose={() => setOpenChatMenuKey('')}
            className="cc-chat-action-menu"
            aria-label={`${chat.name} 任务操作`}
          >
            <button type="button" role="menuitem" aria-label={`修改任务名称 ${chat.name}`} onClick={() => startRenamingHistoryTask(chat)}>
              <TextCursorInput size={14} aria-hidden="true" />
              <span>修改任务名称</span>
            </button>
            <button
              type="button"
              role="menuitem"
              aria-label={`${assignedProjectId ? '移动到项目' : '加入项目'} ${chat.name}`}
              onClick={() => handleOpenProjectPicker(chat)}
            >
              <FolderPlus size={14} />
              <span>{assignedProjectId ? '移动到项目' : '加入项目'}</span>
            </button>
            {assignedProjectId > 0 && (
              <button
                type="button"
                role="menuitem"
                aria-label={`移出当前项目 ${chat.name}`}
                disabled={projectActionTopicId === chat.id}
                onClick={() => handleRemoveFromProject(chat)}
              >
                <X size={14} />
                <span>移出当前项目</span>
              </button>
            )}
            {renderConversationNotificationMenuItem(chat)}
            <button type="button" role="menuitem" aria-label={`${chat.name} 手机扫码`} onClick={() => handleOpenMobileLink(chat, chat.isGroup)}>
              <Smartphone size={14} />
              <span>手机扫码</span>
            </button>
            <button
              type="button"
              role="menuitem"
              aria-label={`${chat.name} 协作管理`}
              disabled={chat.isGroup && !onManageGroup}
              title={chat.isGroup && !onManageGroup ? '协作管理入口暂未接入' : '协作管理'}
              onClick={() => handleOpenCollaborationManagement(chat)}
            >
              <Users size={14} />
              <span>协作管理</span>
            </button>
            {canDeleteGroup ? (
              <button
                type="button"
                role="menuitem"
                className="danger"
                aria-label={`删除任务 ${chat.name}`}
                disabled={deletingTopicId === chat.id}
                onClick={() => {
                  setOpenChatMenuKey('');
                  handleDeleteGroup({ groupId: chat.groupId, topicId: chat.id, name: chat.name });
                }}
              >
                <Trash2 size={14} />
                <span>删除任务</span>
              </button>
            ) : !chat.isGroup && (
              <button
                type="button"
                role="menuitem"
                className="danger"
                aria-label={`${removeLabel} ${chat.name}`}
                disabled={deletingTopicId === chat.id}
                title={removeLabel}
                onClick={() => handleDeleteHistoryTask(chat)}
              >
                <Trash2 size={14} />
                <span>{removeLabel}</span>
              </button>
            )}
          </SidebarFloatingMenu>
        )}
      </>
    );
  };

  const renderConversationRow = (chat) => {
    const taskKind = conversationKind(chat);
    if (taskKind === 'solo_agent' || taskKind === 'multi_agent') {
      const taskLabel = taskKind === 'multi_agent' ? '协作' : '';
      const menuKey = `task:${chat.id}`;
      const selected = selectedHistoryTopicIds.has(String(chat.id));
      return (
        <SidebarItemRow
          key={chat.id}
          className={`cc-history-item cc-conversation-item${historySelectionMode ? ' is-selection-mode' : ''}${selected ? ' is-selected-for-batch' : ''}`}
          active={activeTopic === chat.id}
          data-conversation-kind="agent"
          data-history-topic={chat.id}
          data-task-kind={taskKind === 'multi_agent' ? 'collaboration' : 'solo'}
          data-selected={historySelectionMode ? selected : undefined}
          {...historyTaskSelectionRowProps(chat, selected)}
          onClick={(event) => {
            if (historySelectionMode) {
              toggleHistoryTaskSelection(chat, event);
              return;
            }
            selectConversation(chat);
          }}
        >
          {renderConversationMain(chat, <>{renderTaskLeading(chat)}{renderTaskCopy(chat, null, taskLabel)}</>, true)}
          {renderTaskControls(chat, menuKey, { showPin: true, showTime: true })}
        </SidebarItemRow>
      );
    }

    const displayTime = displayTimeForChat(chat);
    if (chat.isGroup && !chat.isAgentTask) {
      const canDelete = groupOwnerById.get(String(chat.groupId)) === String(user.uid);
      const isPinned = pinnedGroupIds.has(String(chat.id));
      const menuKey = `group:${chat.id}`;
      return (
        <SidebarItemRow
          key={chat.id}
          className="cc-conversation-item cc-group-conversation-item"
          active={activeTopic === chat.id}
          data-conversation-kind="group"
          onClick={() => selectConversation(chat)}
        >
          {renderConversationMain(chat, <><Users size={14} className="prefix cc-chat-row-icon" aria-label="群聊" />
            {renderTaskCopy(chat, chat.preview, '群聊')}</>)}
          <SidebarRowTrailing
            actions={(
              <button
                type="button"
                className="v3-chat-item-action v3-group-menu-trigger"
                title="群聊操作"
                aria-label={`${chat.name} 更多操作`}
                aria-haspopup="menu"
                aria-expanded={openChatMenuKey === menuKey}
                onClick={(event) => {
                  event.stopPropagation();
                  setOpenFriendMenuId('');
                  contactMenuTriggerRef.current = event.currentTarget;
                  setOpenChatMenuKey((current) => current === menuKey ? '' : menuKey);
                }}
              >
                <MoreHorizontal size={15} />
              </button>
            )}
          >
            {displayTime && <span className="cc-chat-row-time">{displayTime}</span>}
          </SidebarRowTrailing>
          {openChatMenuKey === menuKey && (
            <SidebarFloatingMenu anchorRef={contactMenuTriggerRef} onClose={() => setOpenChatMenuKey('')} className="cc-chat-action-menu" aria-label={`${chat.name} 操作`}>
              <button
                type="button"
                role="menuitem"
                aria-label={`${isPinned ? '取消置顶' : '置顶'} ${chat.name}`}
                onClick={() => {
                  togglePinnedGroup(chat.id);
                  setOpenChatMenuKey('');
                }}
              >
                <Pin size={14} fill={isPinned ? 'currentColor' : 'none'} />
                <span>{isPinned ? '取消置顶群聊' : '置顶群聊'}</span>
              </button>
              {renderConversationNotificationMenuItem(chat)}
              <button type="button" role="menuitem" aria-label={`${chat.name} 移动端使用`} onClick={() => handleOpenMobileLink(chat, true)}>
                <Smartphone size={14} />
                <span>移动端使用</span>
              </button>
              <button
                type="button"
                role="menuitem"
                aria-label={`${chat.name} 协作管理`}
                disabled={!onManageGroup}
                title={!onManageGroup ? '协作管理入口暂未接入' : '协作管理'}
                onClick={() => {
                  setOpenChatMenuKey('');
                  onManageGroup?.(topicPayloadForChat(chat, true));
                }}
              >
                <Users size={14} />
                <span>协作管理</span>
              </button>
              {canDelete && (
                <button
                  type="button"
                  role="menuitem"
                  className="danger"
                  aria-label={`删除群聊 ${chat.name}`}
                  disabled={deletingTopicId === chat.id}
                  onClick={() => {
                    setOpenChatMenuKey('');
                    handleDeleteGroup({ groupId: chat.groupId, topicId: chat.id, name: chat.name });
                  }}
                >
                  <Trash2 size={14} />
                  <span>删除群聊</span>
                </button>
              )}
            </SidebarFloatingMenu>
          )}
        </SidebarItemRow>
      );
    }

    if (!chat.isGroup && !chat.isBot) {
      const isOnline = onlineStatusFor(onlineUsers, chat.friendId, chat.isOnline);
      return (
        <SidebarItemRow
          key={chat.id}
          className="cc-conversation-item v3-friend-chat-item"
          active={activeTopic === chat.id}
          data-conversation-kind="direct"
          onClick={() => selectConversation(chat)}
        >
          {renderConversationMain(chat, <><UserRound size={14} className="prefix cc-chat-row-icon" aria-label="单聊" />
            {renderTaskCopy(chat, chat.preview, '单聊')}</>)}
          <SidebarRowTrailing
            actions={(
              <button
                type="button"
                className="v3-chat-item-action v3-friend-menu-trigger"
                title="好友操作"
                aria-label={`${chat.name} 更多操作`}
                aria-haspopup="menu"
                aria-expanded={openFriendMenuId === String(chat.friendId)}
                disabled={friendActionId === String(chat.friendId)}
                onClick={(event) => {
                  event.stopPropagation();
                  setOpenChatMenuKey('');
                  contactMenuTriggerRef.current = event.currentTarget;
                  setOpenFriendMenuId((current) => current === String(chat.friendId) ? '' : String(chat.friendId));
                }}
              >
                <MoreHorizontal size={15} />
              </button>
            )}
          >
            {displayTime && <span className="cc-chat-row-time">{displayTime}</span>}
          </SidebarRowTrailing>
          {openFriendMenuId === String(chat.friendId) && (
            <SidebarFloatingMenu anchorRef={contactMenuTriggerRef} onClose={() => setOpenFriendMenuId('')} className="" aria-label={`${chat.name} 操作`}>
              {renderConversationNotificationMenuItem(chat)}
              <button type="button" role="menuitem" onClick={() => handleFriendAction(chat, 'remove')}>
                <UserX size={14} />
                <span>删除好友</span>
              </button>
              <button type="button" role="menuitem" className="danger" onClick={() => handleFriendAction(chat, 'block')}>
                <Ban size={14} />
                <span>拉黑好友</span>
              </button>
            </SidebarFloatingMenu>
          )}
          <span className={`cc-conversation-presence ${isOnline ? 'online' : 'offline'}`} aria-label={isOnline ? '在线' : '离线'} />
        </SidebarItemRow>
      );
    }

    const menuKey = `history:${chat.id}`;
    return (
      <SidebarItemRow
        key={chat.id}
        className="cc-history-item cc-conversation-item"
        active={activeTopic === chat.id}
        data-conversation-kind="agent"
        onClick={() => selectConversation(chat)}
      >
        {renderConversationMain(chat, <><TaskAgentIcon chat={chat} agentById={agentById} onlineUsers={onlineUsers} />{renderTaskCopy(chat, null, '任务')}</>)}
        {renderTaskControls(chat, menuKey, { showPin: true, showTime: true })}
      </SidebarItemRow>
    );
  };

  const renderContactRow = ({ kind, item }) => {
    if (kind === 'group') {
      const chat = item;
      const displayTime = displayTimeForChat(chat);
      const canDelete = groupOwnerById.get(String(chat.groupId)) === String(user.uid);
      const isPinned = pinnedGroupIds.has(String(chat.id));
      const menuKey = `group:${chat.id}`;
      return (
        <SidebarItemRow
          key={`group:${chat.id}`}
          className="cc-contact-item cc-group-contact-item"
          active={activeTopic === chat.id}
          data-contact-kind="group"
          onClick={() => selectConversation(chat)}
        >
          {renderConversationMain(chat, <><Users size={14} className="prefix cc-chat-row-icon" aria-label="群组" />
            {renderTaskCopy(chat, chat.preview)}</>)}
          <SidebarRowTrailing
            actions={(
              <button
                type="button"
                className="v3-chat-item-action v3-group-menu-trigger"
                title="群组操作"
                aria-label={`${chat.name} 更多操作`}
                aria-haspopup="menu"
                aria-expanded={openChatMenuKey === menuKey}
                onClick={(event) => {
                  event.stopPropagation();
                  setOpenFriendMenuId('');
                  contactMenuTriggerRef.current = event.currentTarget;
                  setOpenChatMenuKey((current) => current === menuKey ? '' : menuKey);
                }}
              >
                <MoreHorizontal size={15} />
              </button>
            )}
          >
            {displayTime && <span className="cc-chat-row-time">{displayTime}</span>}
          </SidebarRowTrailing>
          {openChatMenuKey === menuKey && (
            <SidebarFloatingMenu anchorRef={contactMenuTriggerRef} onClose={() => setOpenChatMenuKey('')} className="cc-chat-action-menu" aria-label={`${chat.name} 操作`}>
              <button
                type="button"
                role="menuitem"
                aria-label={`${isPinned ? '取消置顶' : '置顶'} ${chat.name}`}
                onClick={() => {
                  togglePinnedGroup(chat.id);
                  setOpenChatMenuKey('');
                }}
              >
                <Pin size={14} fill={isPinned ? 'currentColor' : 'none'} />
                <span>{isPinned ? '取消置顶群组' : '置顶群组'}</span>
              </button>
              {renderConversationNotificationMenuItem(chat)}
              <button type="button" role="menuitem" aria-label={`${chat.name} 移动端使用`} onClick={() => handleOpenMobileLink(chat, true)}>
                <Smartphone size={14} />
                <span>移动端使用</span>
              </button>
              <button
                type="button"
                role="menuitem"
                aria-label={`${chat.name} 协作管理`}
                disabled={!onManageGroup}
                title={!onManageGroup ? '协作管理入口暂未接入' : '协作管理'}
                onClick={() => {
                  setOpenChatMenuKey('');
                  onManageGroup?.(topicPayloadForChat(chat, true));
                }}
              >
                <Users size={14} />
                <span>协作管理</span>
              </button>
              {canDelete && (
                <button
                  type="button"
                  role="menuitem"
                  className="danger"
                  aria-label={`删除群聊 ${chat.name}`}
                  disabled={deletingTopicId === chat.id}
                  onClick={() => {
                    setOpenChatMenuKey('');
                    handleDeleteGroup({ groupId: chat.groupId, topicId: chat.id, name: chat.name });
                  }}
                >
                  <Trash2 size={14} />
                  <span>删除群聊</span>
                </button>
              )}
            </SidebarFloatingMenu>
          )}
        </SidebarItemRow>
      );
    }

    if (kind === 'friend') {
      const chat = item;
      const displayTime = displayTimeForChat(chat);
      const isOnline = onlineStatusFor(onlineUsers, chat.friendId, chat.isOnline);
      const hasUnreadMessage = unreadFriendTopicIds.has(chat.id);
      return (
        <SidebarItemRow
          key={`friend:${chat.friendId}`}
          className="cc-contact-item v3-friend-chat-item"
          active={activeTopic === chat.id}
          data-contact-kind="friend"
          data-unread={hasUnreadMessage ? 'true' : undefined}
          onClick={() => selectConversation(chat)}
        >
          {renderConversationMain(chat, <><UserRound
            size={16}
            className={`prefix cc-chat-row-icon cc-friend-contact-icon ${isOnline ? 'online' : 'offline'}`}
            title={isOnline ? '在线' : '离线'}
            aria-label={`好友，${isOnline ? '在线' : '离线'}`}
          />
          <div className="cc-chat-row-copy">
            <span className="cc-chat-row-title">
              <span className="v3-chat-item-label">{chat.name}</span>
              {renderConversationMutedIndicator(chat)}
            </span>
          </div></>)}
          <SidebarRowTrailing
            actions={(
              <button
                type="button"
                className="v3-chat-item-action v3-friend-menu-trigger"
                title="好友操作"
                aria-label={`${chat.name} 联系人操作`}
                aria-haspopup="menu"
                aria-expanded={openFriendMenuId === String(chat.friendId)}
                disabled={friendActionId === String(chat.friendId)}
                onClick={(event) => {
                  event.stopPropagation();
                  setOpenChatMenuKey('');
                  contactMenuTriggerRef.current = event.currentTarget;
                  setOpenFriendMenuId((current) => current === String(chat.friendId) ? '' : String(chat.friendId));
                }}
              >
                <MoreHorizontal size={15} />
              </button>
            )}
          >
            {hasUnreadMessage
              ? <span className="cc-friend-unread-dot" role="status" aria-label={`${chat.name} 有新消息`} />
              : displayTime && <span className="cc-chat-row-time">{displayTime}</span>}
          </SidebarRowTrailing>
          {openFriendMenuId === String(chat.friendId) && (
            <SidebarFloatingMenu anchorRef={contactMenuTriggerRef} onClose={() => setOpenFriendMenuId('')} className="" aria-label={`${chat.name} 操作`}>
              {renderConversationNotificationMenuItem(chat)}
              <button type="button" role="menuitem" onClick={() => handleFriendAction(chat, 'remove')}>
                <UserX size={14} />
                <span>删除好友</span>
              </button>
              <button type="button" role="menuitem" className="danger" onClick={() => handleFriendAction(chat, 'block')}>
                <Ban size={14} />
                <span>拉黑好友</span>
              </button>
            </SidebarFloatingMenu>
          )}
        </SidebarItemRow>
      );
    }

    const agent = item;
    const agentId = agent.uid || agent.id;
    const agentMenuKey = `agent:${agentId}`;
    const agentMenuId = `cc-agent-action-menu-${String(agentId).replace(/[^a-zA-Z0-9_-]/g, '-')}`;
    const agentName = agent.display_name || agent.username;
    const isOnline = onlineStatusFor(onlineUsers, agentId, agent.is_online);
    const owned = isOwnedAgent(agent);
    return (
      <SidebarItemRow
        key={`agent:${agentId}`}
        className="cc-contact-item cc-agent-roster-item"
        data-contact-kind="agent"
        title={agentIdentity(agent)}
        onClick={() => handleSelectAgent(agent)}
      >
        <button
          type="button"
          className="cc-agent-row-main"
          aria-label={`打开 ${agentName} 助手任务`}
          onClick={(event) => {
            event.stopPropagation();
            handleSelectAgent(agent);
          }}
        >
          <AssistantBadge
            size={16}
            className={`prefix cc-chat-row-icon cc-agent-contact-icon ${isOnline ? 'online' : 'offline'}`}
            title={isOnline ? '在线' : '离线'}
            aria-label={`Agent 助手，${isOnline ? '在线' : '离线'}`}
          />
          <div className="cc-chat-row-copy">
            <span className="cc-chat-row-title">
              <span className="v3-chat-item-label">{agentName}</span>
            </span>
          </div>
        </button>
        <SidebarRowTrailing
          className="cc-agent-row-trailing"
          actionsClassName="v3-agent-row-actions"
          actions={(
            <button
              type="button"
              className="v3-chat-item-action v3-friend-menu-trigger cc-agent-menu-trigger"
              title="任务操作"
              aria-label={`${agentName} 任务操作`}
              aria-haspopup="menu"
              aria-expanded={openFriendMenuId === agentMenuKey}
              aria-controls={openFriendMenuId === agentMenuKey ? agentMenuId : undefined}
              disabled={agentActionId === String(agentId)}
              onClick={(event) => {
                event.stopPropagation();
                agentMenuTriggerRef.current = event.currentTarget;
                setOpenChatMenuKey('');
                setOpenFriendMenuId((current) => current === agentMenuKey ? '' : agentMenuKey);
              }}
            >
              <MoreHorizontal size={15} />
            </button>
          )}
        />
        {openFriendMenuId === agentMenuKey && (
          <SidebarFloatingMenu
            anchorRef={agentMenuTriggerRef}
            onClose={() => setOpenFriendMenuId('')}
            id={agentMenuId}
            className="cc-agent-action-menu"
            role="menu"
            aria-label={`${agentName} 任务操作`}
          >
            {owned && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpenFriendMenuId('');
                  setAgentStoreInitialCloudWorker(null);
                  setAgentStoreInitialAgentId(agentId);
                  setShowAgentStore(true);
                }}
              >
                <Settings2 size={14} />
                <span>管理 Agent</span>
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpenFriendMenuId('');
                setMobileLinkAgent(agent);
              }}
            >
              <Smartphone size={14} />
              <span>移动端使用</span>
            </button>
            {!owned && (
              <button
                type="button"
                role="menuitem"
                className="danger"
                onClick={() => {
                  setOpenFriendMenuId('');
                  handleRemoveAgent(agent);
                }}
              >
                <Trash2 size={14} />
                <span>移除助手</span>
              </button>
            )}
          </SidebarFloatingMenu>
        )}
      </SidebarItemRow>
    );
  };

  const renderAgentPendingRequests = () => {
    if (isSearching || agentPendingRequests.length === 0) return null;
    return (
      <div className="v3-agent-request-panel">
        <div className="v3-agent-request-panel-title">新的助手好友申请</div>
        {agentPendingRequests.map((request) => {
          const key = `${request.agent_uid}:${request.from_user_id}`;
          const isReviewing = Boolean(operations.get(reviewKey(request.agent_uid, request))?.pending);
          return (
            <div key={`${key}:${request.created_at || ''}`} className="v3-agent-request-row">
              <div className="v3-agent-request-main">
                <span className="v3-agent-request-name">{request.display_name || request.from_username || `用户 ${request.from_user_id}`}</span>
                <span className="v3-agent-request-target">UID {request.from_user_id} · 申请添加 {request.agent_name}</span>
              </div>
              <button
                type="button"
                className="v3-agent-request-action"
                title="拒绝"
                aria-label={`拒绝助手好友申请，UID ${request.from_user_id}`}
                disabled={isReviewing}
                onClick={() => handleReviewAgentRequest(request, 'reject')}
              >
                <X size={13} />
              </button>
              <button
                type="button"
                className="v3-agent-request-action primary"
                title="通过"
                aria-label={`通过助手好友申请，UID ${request.from_user_id}`}
                disabled={isReviewing}
                onClick={() => handleReviewAgentRequest(request, 'accept')}
              >
                <Check size={13} />
              </button>
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <>
      {compact && (
        <nav className="cc-sidebar-compact-rail" aria-label="任务快捷栏">
          <button
            type="button"
            className="cc-compact-new-chat"
            onClick={() => openNewTaskDialog()}
            aria-label="新建任务"
            title="新建任务"
          >
            <Plus size={20} />
          </button>
          <button
            type="button"
            className="cc-compact-tool"
            onClick={onOpenSearch}
            aria-label="打开全局搜索"
            aria-keyshortcuts="Control+K Meta+K"
            title="搜索"
          >
            <Search size={18} aria-hidden="true" />
          </button>
          {additionalSidebarTools}
          <button
            type="button"
            className="cc-compact-tool cc-compact-history-trigger"
            aria-label="历史任务"
            aria-haspopup="menu"
            aria-expanded={Boolean(compactHistoryPanel)}
            title="历史任务"
            onClick={(event) => compactHistoryPanel ? setCompactHistoryPanel(null) : openCompactHistory(event.currentTarget)}
            onPointerEnter={(event) => openCompactHistory(event.currentTarget)}
            onPointerLeave={scheduleCompactHistoryClose}
            onFocus={(event) => openCompactHistory(event.currentTarget)}
          >
            <History size={18} aria-hidden="true" />
          </button>
          {compactHistoryPanel && createPortal(
            <div
              className="cc-compact-history-panel"
              role="menu"
              aria-label="历史任务列表"
              style={compactHistoryPanel}
              onPointerEnter={() => {
                if (compactHistoryCloseTimerRef.current) clearTimeout(compactHistoryCloseTimerRef.current);
              }}
              onPointerLeave={scheduleCompactHistoryClose}
            >
              <div className="cc-compact-history-heading">历史任务</div>
              <div data-loading-region="" className="cc-compact-history-list" onScroll={() => setCompactHistoryTooltip(null)}>
              {compactChats.length === 0 ? (
                !conversationsLoaded ? <LoadingState kind="tasks" label="正在读取任务" compact />
                  : conversationsError ? <div className="cc-compact-history-empty cc-conversation-load-error" role="alert"><span>历史任务加载失败</span><button type="button" onClick={refreshConversations}>重试</button></div>
                    : <div className="cc-compact-history-empty">暂无历史任务</div>
              ) : compactChats.map((chat) => (
                <button
                  type="button"
                  role="menuitem"
                  key={chat.id}
                  className={`cc-compact-history-item${activeTopic === chat.id ? ' active' : ''}`}
                  onClick={() => {
                    setCompactHistoryTooltip(null);
                    setCompactHistoryPanel(null);
                    selectConversation(chat);
                  }}
                  aria-label={`打开任务：${chat.name}${unsentTopics?.has(chat.id) ? '，有未发送内容' : ''}`}
                  aria-describedby={compactHistoryTooltip?.topicId === chat.id ? 'cc-compact-history-tooltip' : undefined}
                  onMouseEnter={(event) => showCompactHistoryTooltip(event, chat)}
                  onMouseLeave={() => setCompactHistoryTooltip(null)}
                  onFocus={(event) => showCompactHistoryTooltip(event, chat)}
                  onBlur={() => setCompactHistoryTooltip(null)}
                >
                  <span className="cc-compact-history-label">{chat.name}</span>
                  {unsentTopics?.has(chat.id) && <span className="cc-task-unsent">未发送</span>}
                  <CompactTaskStatusIndicator
                    status={taskStatusForDisplay(chat)}
                    className="cc-compact-history-status"
                  />
                  {activeTopic === chat.id && <Check size={14} aria-hidden="true" />}
                </button>
              ))}
              </div>
            </div>,
            document.body,
          )}
          {compactHistoryPanel && compactHistoryTooltip && createPortal(
            <div
              id="cc-compact-history-tooltip"
              className="cc-compact-history-tooltip"
              role="tooltip"
              style={compactHistoryTooltip.style}
            >
              {compactHistoryTooltip.name}
            </div>,
            document.body,
          )}
        </nav>
      )}

      {!compact && !tide && <div className="cc-sidebar-tools">
        <button type="button" className="cc-sidebar-primary cc-sidebar-new-task-entry" onClick={() => openNewTaskDialog()}>
          <Plus size={17} />
          <span>新建任务</span>
        </button>
        {additionalSidebarTools}
      </div>}

      {!compact && <div
        ref={attachSidebarList}
        onKeyDown={event => {
          if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.defaultPrevented) return;
          if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
          const rows = Array.from(event.currentTarget.querySelectorAll('.cc-history-item > button.cc-sidebar-row-main'));
          const index = rows.indexOf(event.target);
          if (index < 0) return;
          event.preventDefault();
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1
            : index + (event.key === 'ArrowUp' ? -1 : 1);
          rows[next]?.focus();
        }}
        data-loading-region=""
        className={`v3-chat-list${historySelectionMode ? ' is-history-selection-mode' : ''}`}
      >

        {/* 历史任务：只承载单人 + Agent 与多人 + Agent 两种工作会话 */}
        <SidebarSectionHeader
          dropProps={taskDropProps()}
          className={`cc-conversation-section${historySelectionMode ? ' cc-history-selection-section' : ''}${(isSearching || !projectsCollapsed) ? ' cc-section-after-expanded-content' : ''}`}
          label={historySelectionMode ? '选择历史任务' : tide ? '最近任务' : '历史任务'}
          sectionRef={conversationsSectionRef}
          expanded={!collapsed.conversations}
          onToggle={() => toggleCollapsed('conversations')}
          action={(
            <div className="cc-history-section-actions">
              <button
                type="button"
                className="cc-section-add cc-history-select-trigger"
                onClick={historySelectionMode ? exitHistorySelectionMode : enterHistorySelectionMode}
                title={historySelectionMode ? t('sidebar_batch_select_done') : t('sidebar_batch_empty_selection')}
                aria-label={historySelectionMode ? t('sidebar_batch_select_done_aria') : t('sidebar_batch_select_history')}
                aria-pressed={historySelectionMode}
                disabled={Boolean(batchAction)}
              >
                {historySelectionMode ? <Check size={15} strokeWidth={2.4} /> : <ListChecks size={15} />}
              </button>
              {tide && !historySelectionMode && <button type="button" className="cc-section-add" onClick={onOpenSearch} title="搜索任务" aria-label="搜索任务"><Search size={16}/></button>}
              {!historySelectionMode && <RunningTasks items={taskActivity} onSelect={selectConversation} />}
            </div>
          )}
        />
        <TideFold enabled={tide} open={isSearching || !collapsed.conversations} className="q-recent-scroll">{() => (conversationChats.length === 0 && !isSearching ? (
          !conversationsLoaded ? <LoadingState kind="tasks" label="正在读取任务" className="cc-conversation-loading" compact />
            : conversationsError ? <div className="cc-sidebar-empty cc-conversation-empty cc-conversation-load-error" role="alert"><span>历史任务加载失败</span><button type="button" onClick={refreshConversations}>重试</button></div>
              : <div className="cc-sidebar-empty cc-conversation-empty">选择一个 Agent 开始新任务</div>
        ) : (
          <>
            {conversationChats.map(renderConversationRow)}
            {hiddenConversationCount > 0 && (
              <button
                type="button"
                className="cc-conversation-more"
                aria-label={`显示其余 ${hiddenConversationCount} 个任务`}
                onClick={() => setChatRenderLimit((current) => current + SIDEBAR_CHAT_RENDER_STEP)}
              >
                显示更多任务（还有 {hiddenConversationCount} 个）
              </button>
            )}
          </>
        ))}</TideFold>

        {!tide && <>
        <SidebarSectionHeader
          className="cc-contacts-section"
          label="联系人"
          sectionRef={contactsSectionRef}
          expanded={isSearching || !contactsCollapsed}
          onToggle={() => toggleCollapsed('contacts')}
          toggleContent={hasUnreadFriendMessages && (
            <span className="cc-section-unread-dot" role="status" aria-label="联系人有新消息" />
          )}
          status={(pending.length + agentPendingRequests.length) > 0 && (
            <span
              className="v3-agent-request-badge cc-section-request-badge"
              role="status"
              aria-label={`${pending.length + agentPendingRequests.length} 个待处理好友申请`}
            >
              {pending.length + agentPendingRequests.length}
            </span>
          )}
          action={(
            <button
              type="button"
              className="cc-section-add cc-contact-section-menu-trigger"
              title="联系人操作"
              aria-label="联系人更多操作"
              aria-haspopup="menu"
              aria-expanded={showContactActions}
              aria-controls="cc-contact-section-menu"
              onClick={() => {
                setOpenFriendMenuId('');
                setOpenChatMenuKey('');
                setOpenProjectMenuId(null);
                setShowContactActions((current) => !current);
              }}
            >
              <MoreHorizontal size={15} />
            </button>
          )}
        >
          {showContactActions && (
            <div
              id="cc-contact-section-menu"
              className="v3-friend-action-menu cc-project-action-menu cc-contact-section-menu"
              role="menu"
              aria-label="联系人操作"
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setShowContactActions(false);
                  setAddFriendInitialFocus('search');
                  setShowAddFriend(true);
                }}
              >
                <UserPlus size={14} />
                <span>添加好友/助手</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setShowContactActions(false);
                  setShowCreateGroup(true);
                }}
              >
                <Users size={14} />
                <span>创建群组</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setShowContactActions(false);
                  setAgentStoreInitialCloudWorker(null);
                  setAgentStoreInitialAgentId(null);
                  setShowAgentStore(true);
                }}
              >
                <AssistantBadge size={14} />
                <span>Agent 助手</span>
              </button>
            </div>
          )}
        </SidebarSectionHeader>
        {(isSearching || !contactsCollapsed) && (
          <>
            {!isSearching && pending.length > 0 && (
              <div className="cc-contact-requests">
                <div className="cc-contact-requests-title">
                  好友请求 ({pending.length})
                </div>
                {pending.map((req) => (
                  <FriendRequest key={req.id} request={req} onAccept={() => handleAccept(req.from_user_id)} onReject={() => handleReject(req.from_user_id)} />
                ))}
              </div>
            )}
            {renderAgentPendingRequests()}
            {contactItems.length === 0 && !isSearching ? (
              <div className="cc-sidebar-empty cc-contacts-empty">暂无联系人</div>
            ) : (
              contactItems.map(renderContactRow)
            )}
          </>
        )}
        </>}
        <SidebarSectionHeader
          className={`cc-project-section${(isSearching || !contactsCollapsed) ? ' cc-section-after-expanded-content' : ''}`}
          label="项目"
          sectionRef={projectsSectionRef}
          expanded={isSearching || !projectsCollapsed}
          onToggle={() => toggleCollapsed('projects')}
          action={(
            <button
              type="button"
              className="cc-section-add"
              title="新建项目"
              aria-label="新建项目"
              onClick={() => {
                setProjectPickerTask(null);
                setShowCreateProject(true);
                setNewProjectName('');
              }}
            >
              <Plus size={15} />
            </button>
          )}
        />
        <div className={pinnedProjects && !projectsCollapsed && !isSearching ? 'cc-project-reveal' : 'cc-project-contents'}>
        {!projectsCollapsed && projectStatus === 'failed' && (
          <div className="cc-sidebar-empty cc-project-empty cc-conversation-load-error" role="alert">
            <span>项目加载失败</span><button type="button" onClick={loadProjects}>重试</button>
          </div>
        )}
        <TideFold enabled={tide} open={isSearching || !projectsCollapsed}>{() => (filteredProjects.length === 0 && !isSearching ? (
          projectStatus === 'failed' ? null :
            <div className="cc-sidebar-empty cc-project-empty" role="status">{projectStatus === 'loading' ? '正在读取项目…' : '暂无项目'}</div>
        ) : (
          filteredProjects.map((project) => {
            const projectId = Number(project.id);
            const projectCount = project.task_count ?? projectTasksById.get(projectId)?.length ?? 0;
            const projectRows = projectTaskRowsById.get(projectId) || { expanded: false, tasks: [], hiddenTaskCount: 0 };
            const { expanded, tasks: projectTasks, hiddenTaskCount = 0 } = projectRows;
            return (
              <React.Fragment key={project.id}>
                <SidebarItemRow className="cc-project-row" {...taskDropProps(project)}>
                  <button
                    type="button"
                    className="cc-project-item cc-sidebar-row-main"
                    aria-label={`${expanded ? '收起项目' : '打开项目'} ${project.name}`}
                    aria-expanded={expanded}
                    onClick={() => toggleProjectExpansion(projectId)}
                  >
                    {pictureKey && pictures?.[projectId]?.startsWith('data:image/') ?
                      <img className="q-project-picture" src={pictures[projectId]} alt="" draggable={false} /> : expanded
                      ? <FolderOpen size={14} className="prefix cc-chat-row-icon" />
                      : <Folder size={14} className="prefix cc-chat-row-icon" />}
                    <div className="cc-chat-row-copy">
                      <span className="v3-chat-item-label">{project.name}</span>
                    </div>
                  </button>
                  <SidebarRowTrailing
                    actions={(
                      <button
                        type="button"
                        className="v3-chat-item-action cc-project-menu-trigger"
                        title="项目操作"
                        aria-label={`${project.name} 项目操作`}
                        aria-haspopup="menu"
                        aria-expanded={openProjectMenuId === projectId}
                        disabled={projectActionId === projectId}
                        onClick={(event) => {
                          event.stopPropagation();
                          setOpenFriendMenuId('');
                          setOpenChatMenuKey('');
                          setOpenProjectMenuId((current) => current === projectId ? null : projectId);
                        }}
                      >
                        <MoreHorizontal size={15} />
                      </button>
                    )}
                  >
                    <span className="cc-project-count" aria-label={`${projectCount} 个任务`}>{projectCount}</span>
                  </SidebarRowTrailing>
                  {openProjectMenuId === projectId && (
                    <div className="v3-friend-action-menu cc-project-action-menu" role="menu" onClick={(event) => event.stopPropagation()}>
                      <button type="button" role="menuitem" onClick={() => handleCreateTaskInProject(project)}>
                        <Plus size={14} />
                        <span>新建任务</span>
                      </button>
                      <button type="button" role="menuitem" onClick={() => handleOpenProjectTaskPicker(project)}>
                        <FolderPlus size={14} />
                        <span>添加已有任务</span>
                      </button>
                      {pictureKey && <ProjectPictureMenu storageKey={pictureKey} projectId={projectId}
                        current={pictures?.[projectId]} close={() => setOpenProjectMenuId(id => id === projectId ? null : id)} />}
                      <button type="button" role="menuitem" onClick={() => openProjectRename(project)}>
                        <Pencil size={14} />
                        <span>更改项目名称</span>
                      </button>
                      <button type="button" role="menuitem" className="danger" onClick={() => handleDeleteProject(project)}>
                        <Trash2 size={14} />
                        <span>删除项目</span>
                      </button>
                    </div>
                  )}
                </SidebarItemRow>
                <TideFold enabled={tide && !isSearching} open={expanded} className="q-folder-rows">{() => (projectTasks.length > 0 ? (
                  <>
                    {projectTasks.map((chat, index) => {
                  const menuKey = `project:${chat.id}`;
                  const taskKind = conversationKind(chat);
                  const taskLabel = taskKind === 'multi_agent' ? '协作' : '';
                  const selected = selectedHistoryTopicIds.has(String(chat.id));
                  return (
                    <SidebarItemRow
                      key={chat.id}
                      className={`cc-history-item cc-conversation-item cc-project-task-item${historySelectionMode ? ' is-selection-mode' : ''}${selected ? ' is-selected-for-batch' : ''}`}
                      active={activeTopic === chat.id}
                      level={2}
                      data-unfold={tide && !isSearching || undefined}
                      style={tide && !isSearching ? { '--q-step': Math.min(index, 5) } : undefined}
                      data-task-kind={taskKind === 'multi_agent' ? 'collaboration' : 'solo'}
                      aria-label={historySelectionMode ? undefined : `打开项目任务 ${chat.name}`}
                      data-selected={historySelectionMode ? selected : undefined}
                      {...historyTaskSelectionRowProps(chat, selected)}
                      onClick={(event) => {
                        if (historySelectionMode) {
                          toggleHistoryTaskSelection(chat, event);
                          return;
                        }
                        selectConversation(chat);
                      }}
                    >
                      {renderConversationMain(chat, <>{renderTaskLeading(chat)}{renderTaskCopy(chat, null, taskLabel)}</>, true)}
                      {renderTaskControls(chat, menuKey, { showPin: true, showTime: true })}
                    </SidebarItemRow>
                  );
                })}
                    {hiddenTaskCount > 0 && (
                      <button
                        type="button"
                        className="cc-project-task-more"
                        aria-label={`展开显示 ${project.name} 的其余 ${hiddenTaskCount} 个任务`}
                        onClick={() => revealProjectTasks(projectId)}
                      >
                        展开显示
                      </button>
                    )}
                  </>
                ) : (
                  <div className="cc-sidebar-empty cc-project-task-empty">暂无任务</div>
                ))}</TideFold>
              </React.Fragment>
            );
          })
        ))}</TideFold>

        {tide && !historySelectionMode && <button className="tide-organize" type="button" disabled={organizing} title="整理最近 30 项任务，确认后才移动。仅在设置中开启模型时可能消耗额度。" onClick={()=>organizeTideTasks()}>
          <WandSparkles size={16}/>{organizing ? '正在阅读近期对话…' : '自动整理对话为项目'}
        </button>}
        </div>
        {isSearching && !hasSearchResults && (
          <div className="cc-search-empty" style={{ padding: 40, textAlign: 'center', color: 'var(--v3-text-muted)', fontSize: '13px' }}>没有匹配结果</div>
        )}

      </div>}

      {tide && (!historySelectionMode || draggedTask) && <div className="tide-recent" {...taskDropProps(null, true)}>
        <TideFold open={showHidden && !draggedTask}>
          {trashRows.map(chat =>
            <button type="button" key={chat.id} onClick={() => removedTasks.has(String(chat.id)) ? updateTrash([chat], false) : restoreHistoryTask(chat.id)}>{chat.name} · 恢复</button>)}
          {!trashRows.length && <p>暂无可恢复的任务</p>}
        </TideFold>
        <button type="button" aria-expanded={showHidden} onClick={() => setShowHidden(!showHidden)}><Trash2 size={15}/>{draggedTask ? (dropTarget === 'trash' ? '松开移入最近删除' : '拖到这里移除') : '最近删除'}</button>
      </div>}
      {!compact && historySelectionMode && (
        <section
          className="cc-history-batch-bar"
          data-has-selection={selectedHistoryTasks.length > 0 ? 'true' : 'false'}
          aria-label={t('sidebar_batch_bar_label')}
        >
          <div className="cc-history-batch-summary" role="status" aria-live="polite">
            <strong>{selectedHistoryTasks.length > 0
              ? t('sidebar_batch_selected_count', { count: selectedHistoryTasks.length })
              : t('sidebar_batch_empty_selection')}</strong>
            {selectedUndeletableTaskCount > 0 && (
              <span id="cc-history-batch-permission-note" className="cc-history-batch-permission-note">
                {t('sidebar_batch_delete_unauthorized', { count: selectedUndeletableTaskCount })}
              </span>
            )}
            <button
              type="button"
              className="cc-history-batch-text-action"
              aria-label={selectionScopeFullySelected
                ? t('sidebar_batch_clear_selected_aria')
                : (isSearching
                  ? t('sidebar_batch_select_search_aria')
                  : t('sidebar_batch_select_all_aria'))}
              onClick={toggleTaskSelectionScope}
              disabled={taskSelectionScopeChats.length === 0 || Boolean(batchAction)}
            >
              {selectionScopeFullySelected
                ? t('sidebar_batch_clear')
                : (isSearching ? t('sidebar_batch_select_search') : t('sidebar_batch_select_all'))}
            </button>
            <button
              type="button"
              className="cc-history-batch-text-action cc-history-batch-mobile-done"
              onClick={exitHistorySelectionMode}
              disabled={Boolean(batchAction)}
            >
              {t('sidebar_batch_select_done')}
            </button>
          </div>
          <div className="cc-history-batch-actions" role="toolbar" aria-label={t('sidebar_batch_toolbar_label')}>
            <div className="cc-history-batch-menu-wrap">
              <button
                type="button"
                className="cc-history-batch-action cc-batch-project-trigger"
                aria-label={t('sidebar_batch_project_aria')}
                aria-haspopup="menu"
                aria-expanded={showBatchProjectActions}
                disabled={selectedHistoryTasks.length === 0 || Boolean(batchAction)}
                onClick={() => {
                  setShowBatchNotificationActions(false);
                  setShowBatchProjectActions((current) => !current);
                }}
              >
                <FolderPlus size={15} aria-hidden="true" />
                <span>{t('sidebar_batch_project')}</span>
              </button>
              {showBatchProjectActions && (
                <div className="v3-friend-action-menu cc-batch-action-menu cc-batch-project-menu" role="menu" aria-label={t('sidebar_batch_project_aria')}>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setShowBatchProjectActions(false);
                      setShowBatchProjectPicker(true);
                    }}
                  >
                    <FolderPlus size={14} />
                    <span>{t('sidebar_batch_move_to_project')}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={selectedProjectTaskCount === 0}
                    onClick={handleBatchRemoveFromProject}
                  >
                    <X size={14} />
                    <span>{t('sidebar_batch_remove_from_project', { count: selectedProjectTaskCount })}</span>
                  </button>
                </div>
              )}
            </div>
            <div className="cc-history-batch-menu-wrap">
              <button
                type="button"
                className="cc-history-batch-action cc-batch-notification-trigger"
                aria-label={t('sidebar_batch_notification_aria')}
                aria-haspopup="menu"
                aria-expanded={showBatchNotificationActions}
                disabled={selectedHistoryTasks.length === 0 || Boolean(batchAction)}
                onClick={() => {
                  setShowBatchProjectActions(false);
                  setShowBatchNotificationActions((current) => !current);
                }}
              >
                <Bell size={15} aria-hidden="true" />
                <span>{t('sidebar_batch_notification')}</span>
              </button>
              {showBatchNotificationActions && (
                <div className="v3-friend-action-menu cc-batch-action-menu cc-batch-notification-menu" role="menu" aria-label={t('sidebar_batch_notification_aria')}>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={selectedUnmutedTasks.length === 0}
                    onClick={() => {
                      setShowBatchNotificationActions(false);
                      handleBatchConversationNotifications(true);
                    }}
                  >
                    <BellOff size={14} />
                    <span>{t('sidebar_batch_mute', { count: selectedUnmutedTasks.length })}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={selectedMutedTasks.length === 0}
                    onClick={() => {
                      setShowBatchNotificationActions(false);
                      handleBatchConversationNotifications(false);
                    }}
                  >
                    <Bell size={14} />
                    <span>{t('sidebar_batch_unmute', { count: selectedMutedTasks.length })}</span>
                  </button>
                </div>
              )}
            </div>
            <button
              type="button"
              className="cc-history-batch-action danger"
              aria-label={t('sidebar_batch_delete_aria', { count: selectedDeletableTasks.length })}
              aria-describedby={selectedUndeletableTaskCount > 0 ? 'cc-history-batch-permission-note' : undefined}
              disabled={selectedDeletableTasks.length === 0 || Boolean(batchAction)}
              onClick={handleBatchDeleteHistoryTasks}
            >
              <Trash2 size={15} aria-hidden="true" />
              <span>{batchAction === 'delete' ? t('sidebar_batch_deleting') : t('sidebar_batch_delete')}</span>
            </button>
          </div>
          <div className="cc-history-batch-exit-actions" aria-label={t('sidebar_batch_exit_actions_aria')}>
            <button
              type="button"
              className="cc-history-batch-exit-button"
              aria-label={t('sidebar_batch_cancel_selection_aria')}
              onClick={exitHistorySelectionMode}
              disabled={Boolean(batchAction)}
            >
              {t('sidebar_batch_cancel')}
            </button>
            <button
              type="button"
              className="cc-history-batch-exit-button is-confirm"
              aria-label={t('sidebar_batch_confirm_selection_aria')}
              onClick={exitHistorySelectionMode}
              disabled={Boolean(batchAction)}
            >
              {t('sidebar_batch_confirm')}
            </button>
          </div>
        </section>
      )}

      {tide && review && review.revision === getAuthRevision() && createPortal(
        <dialog className="tide-review" aria-label="整理对话" ref={node=>{if (node && !node.open) node.showModal?.();}}
          onCancel={e=>{e.preventDefault(); if (!organizing) setReview(null);}}>
          <header>
            <svg className="tr-art" viewBox="0 0 68 60" fill="none" aria-hidden="true">
              <path d="M6 20Q6 15 11 15H25L31 21H54Q58 21 58 26V49H10Z" fill="#b58148"/>
              <g transform="rotate(-12 31 30)"><rect x="14" y="10" width="35" height="34" rx="4" fill="#fffcf3"/>
                <path d="M20 17H33M20 22H41" stroke="#dcc7a1" strokeWidth="2" strokeLinecap="round"/></g>
              <path d="M5 30Q4 26 9 26H60Q64 26 63 30L59 49Q58 53 53 53H15Q10 53 9 49Z" fill="#edb964"/>
              <path d="M5 29Q6 26 10 26H60" stroke="#ffdf9e" strokeWidth="2"/>
              <path d="M28 35H42" stroke="#fff3d3" strokeWidth="4" strokeLinecap="round"/>
              <path d="M54 1Q55 10 63 11Q55 12 54 21Q53 12 45 11Q53 10 54 1M39 1L40 5L44 6L40 7L39 11L38 7L34 6L38 5Z" fill="currentColor"/>
            </svg>
            <div><h3>整理对话</h3><p role="status">{review.info}</p></div>
            <button type="button" aria-label="关闭整理对话" disabled={organizing} onClick={()=>setReview(null)}><X size={17}/></button>
          </header>
          <div className="tr-bar">
            <button aria-pressed={!review.onlyMoving} onClick={()=>setReview({...review,onlyMoving:false})}>全部 <b>{review.tasks.length}</b></button>
            <button aria-pressed={!!review.onlyMoving} disabled={!moveCount} onClick={()=>setReview({...review,onlyMoving:true})}>待移动 <b>{moveCount}</b></button>
            <button disabled={organizing || review.failed} onClick={()=>setReview({...review,choices:review.suggestions,onlyMoving:false})}>恢复建议</button>
          </div>
          <div className="tr-list" key={String(!!review.onlyMoving)+review.offset}>
            {review.tasks.map(chat=>{
              const target = review.choices[chat.id];
              if (review.onlyMoving && !target) return null;
              return <label key={chat.id} className={target ? 'has-target' : ''}>
                {target ? <Check size={16}/> : <MessageCircle size={16}/>}
                <span title={chat.name}>{chat.name}</span>
                <div className="tr-destination">
                  {target ? <FolderOpen size={15}/> : <Plus size={14}/>}
                  <select aria-label={chat.name+' 的目标项目'} disabled={organizing} value={target || ''}
                    onChange={e=>setReview({...review,onlyMoving:review.onlyMoving && !!(e.target.value || moveCount>1),
                      choices:{...review.choices,[chat.id]:e.target.value}})}>
                    <option value="">{target ? '留在最近任务' : '选择项目'}</option>
                    {projects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                  <ChevronDown size={14}/>
                </div>
              </label>;
            })}
          </div>
          <footer>
            <small>未选项目的对话保留在最近任务</small>
            {review.more && !moveCount && <button disabled={organizing} onClick={()=>organizeTideTasks(review.offset+30)}>下一批</button>}
            <button disabled={!moveCount || organizing} onClick={applyMoves}>{organizing ? '整理中…' : moveCount ? '确认移动 '+moveCount+' 项' : '请选择项目'}</button>
          </footer>
        </dialog>,document.body)}
      {showNewChat && createPortal(
        <div className="name-dialog-overlay cc-new-task-overlay" onClick={closeNewTaskDialog} onKeyDown={escapeDialog(closeNewTaskDialog)}>
          <section className="name-dialog cc-new-task-dialog" role="dialog" aria-modal="true" aria-label={newTaskProject ? `在${newTaskProject.name}中新建任务` : '新建任务'} onClick={(e) => e.stopPropagation()}>
            <header className="cc-new-task-header">
              <h3>{newTaskProject ? `在“${newTaskProject.name}”中新建任务` : '选择 AI 助手开始任务'}</h3>
              <button type="button" className="cc-dialog-close" onClick={closeNewTaskDialog} aria-label="关闭">
                <X size={18} />
              </button>
            </header>
            <div className="cc-new-task-body">
            {agents.length === 0 ? (
              <div className="cc-new-task-empty">
                <strong>暂无 AI 助手</strong>
                <span>请先在“联系人”中添加或创建 AI 助手</span>
              </div>
            ) : (
              <div className="cc-new-task-agent-list">
                {agents.map((agent) => (
                  <button type="button" className="cc-new-task-agent" key={agent.uid || agent.id} onClick={() => handleNewChatWithAgent(agent)}>
                    <AssistantBadge size={18} />
                    <span>{agent.display_name || agent.username}</span>
                  </button>
                ))}
              </div>
            )}
            </div>
          </section>
        </div>,
        document.body,
      )}

      {taskPickerProject && createPortal(
        <div className="name-dialog-overlay cc-new-task-overlay" onClick={closeProjectTaskPicker} onKeyDown={escapeDialog(closeProjectTaskPicker)}>
          <section className="name-dialog cc-new-task-dialog cc-project-picker-dialog" role="dialog" aria-modal="true" aria-label="添加已有任务" onClick={(event) => event.stopPropagation()}>
            <header className="cc-new-task-header">
              <h3>添加已有任务</h3>
              <button type="button" className="cc-dialog-close" onClick={closeProjectTaskPicker} aria-label="关闭添加已有任务">
                <X size={18} />
              </button>
            </header>
            <div className="cc-new-task-body">
              <div className="cc-project-picker-target">选择要加入“{taskPickerProject.name}”的任务</div>
              {availableProjectTasks.length === 0 ? (
                <div className="cc-new-task-empty cc-project-picker-empty">
                  <Zap size={20} aria-hidden="true" />
                  <strong>暂无可添加任务</strong>
                  <span>已归入项目的任务不会出现在这里</span>
                </div>
              ) : (
                <div className="cc-new-task-agent-list cc-project-picker-list">
                  {availableProjectTasks.map((chat) => {
                    const selected = selectedProjectTaskIds.has(String(chat.id));
                    return (
                      <button
                        type="button"
                        className={`cc-new-task-agent cc-project-task-option ${selected ? 'is-selected' : ''}`}
                        key={chat.id}
                        aria-pressed={selected}
                        disabled={Boolean(projectActionTopicId)}
                        onClick={() => toggleProjectTaskSelection(chat.id)}
                      >
                        <Zap size={17} />
                        <span className="cc-project-task-option-name">{chat.name}</span>
                        <span className="cc-project-task-selection-indicator" aria-hidden="true">
                          {selected && <Check size={14} />}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
              <div className="cc-new-task-actions cc-project-picker-actions">
                <button type="button" className="oc-btn oc-btn-default" disabled={Boolean(projectActionTopicId)} onClick={closeProjectTaskPicker}>取消</button>
                <button
                  type="button"
                  className="oc-btn oc-btn-primary"
                  disabled={selectedProjectTaskIds.size === 0 || Boolean(projectActionTopicId)}
                  onClick={handleAddTasksToProject}
                >
                  {projectActionTopicId ? '添加中…' : `添加${selectedProjectTaskIds.size ? `（${selectedProjectTaskIds.size}）` : ''}`}
                </button>
              </div>
            </div>
          </section>
        </div>,
        document.body,
      )}

      {showBatchProjectPicker && createPortal(
        <div
          className="name-dialog-overlay cc-new-task-overlay"
          onClick={() => {
            if (!batchAction) setShowBatchProjectPicker(false);
          }}
        >
          <section className="name-dialog cc-new-task-dialog cc-project-picker-dialog" role="dialog" aria-modal="true" aria-label={t('sidebar_batch_project_picker_aria')} onClick={(event) => event.stopPropagation()}>
            <header className="cc-new-task-header">
              <h3>{t('sidebar_batch_move_to_project_title')}</h3>
              <button
                type="button"
                className="cc-dialog-close"
                onClick={() => setShowBatchProjectPicker(false)}
                aria-label={t('sidebar_batch_close_project_picker')}
                disabled={Boolean(batchAction)}
              >
                <X size={18} />
              </button>
            </header>
            <div className="cc-new-task-body">
              <div className="cc-project-picker-target">
                {t('sidebar_batch_move_selected', { count: selectedHistoryTasks.length })}
              </div>
              {projects.length === 0 ? (
                <div className="cc-new-task-empty cc-project-picker-empty">
                  <FolderPlus size={20} aria-hidden="true" />
                  <strong>{t('sidebar_batch_no_projects')}</strong>
                  <span>{t('sidebar_batch_create_project_hint')}</span>
                </div>
              ) : (
                <div className="cc-new-task-agent-list cc-project-picker-list">
                  {projects.map((project) => {
                    const alreadyInProject = selectedHistoryTasks.length > 0
                      && selectedHistoryTasks.every((chat) => projectIdFor(chat) === Number(project.id));
                    return (
                      <button
                        type="button"
                        className="cc-new-task-agent"
                        key={project.id}
                        disabled={selectedHistoryTasks.length === 0 || Boolean(batchAction)}
                        onClick={() => handleBatchAssignProject(project)}
                      >
                        {alreadyInProject ? <Check size={17} /> : <Folder size={17} />}
                        <span>{project.name}</span>
                      </button>
                    );
                  })}
                </div>
              )}
              <div className="cc-new-task-actions cc-project-picker-actions">
                <button
                  type="button"
                  className="oc-btn oc-btn-default"
                  disabled={Boolean(batchAction)}
                  onClick={() => setShowBatchProjectPicker(false)}
                >
                  {t('sidebar_batch_cancel')}
                </button>
              </div>
            </div>
          </section>
        </div>,
        document.body,
      )}

      {projectPickerTask && !showCreateProject && createPortal(
        <div className="name-dialog-overlay cc-new-task-overlay" onClick={closeProjectDialog} onKeyDown={escapeDialog(closeProjectDialog)}>
          <section className="name-dialog cc-new-task-dialog cc-project-picker-dialog" role="dialog" aria-modal="true" aria-label="选择项目" aria-labelledby="cc-project-picker-title" onClick={(e) => e.stopPropagation()}>
            <header className="cc-new-task-header">
              <h3 id="cc-project-picker-title">加入项目</h3>
              <button type="button" className="cc-dialog-close" onClick={closeProjectDialog} aria-label="关闭加入项目">
                <X size={18} />
              </button>
            </header>
            <div className="cc-new-task-body">
              <div className="cc-project-picker-target">将“{projectPickerTask.name}”加入项目</div>
              {projects.length === 0 ? (
                <div className="cc-new-task-empty cc-project-picker-empty">
                  <FolderPlus size={20} aria-hidden="true" />
                  <strong>暂无可用项目</strong>
                  <span>先新建一个项目，再加入当前任务</span>
                </div>
              ) : (
                <div className="cc-new-task-agent-list cc-project-picker-list">
                  {projects.map((project) => {
                    const selected = projectIdFor(projectPickerTask) === Number(project.id);
                    return (
                      <button
                        type="button"
                        className="cc-new-task-agent"
                        key={project.id}
                        disabled={selected || projectActionTopicId === projectPickerTask.id}
                        onClick={() => handleAssignProject(project)}
                      >
                        {selected ? <Check size={17} /> : <Folder size={17} />}
                        <span>{project.name}</span>
                      </button>
                    );
                  })}
                  {projectIdFor(projectPickerTask) > 0 && (
                    <button
                      type="button"
                      className="cc-new-task-agent cc-project-remove-option"
                      disabled={projectActionTopicId === projectPickerTask.id}
                      onClick={() => handleRemoveFromProject(projectPickerTask)}
                    >
                      <X size={17} />
                      <span>移出当前项目</span>
                    </button>
                  )}
                </div>
              )}
              <div className="cc-new-task-actions cc-project-picker-actions">
                <button type="button" className="oc-btn oc-btn-default" onClick={closeProjectDialog}>取消</button>
                <button type="button" className="oc-btn oc-btn-primary" onClick={() => { setShowCreateProject(true); setNewProjectName(''); }}>新建项目</button>
              </div>
            </div>
          </section>
        </div>,
        document.body,
      )}

      {showCreateProject && createPortal(
        <div className="name-dialog-overlay cc-new-task-overlay" onClick={closeProjectDialog} onKeyDown={escapeDialog(closeProjectDialog)}>
          <section className="name-dialog cc-new-task-dialog" role="dialog" aria-modal="true" aria-label="新建项目" onClick={(e) => e.stopPropagation()}>
            <header className="cc-new-task-header">
              <h3>新建项目</h3>
              <button type="button" className="cc-dialog-close" onClick={closeProjectDialog} aria-label="关闭">
                <X size={18} />
              </button>
            </header>
            <div className="cc-new-task-body">
              <input
                autoFocus
                className="oc-auth-input cc-new-task-name"
                value={newProjectName}
                maxLength={128}
                onChange={(e) => setNewProjectName(e.target.value)}
                readOnly={Boolean(createdProject || projectActionTopicId)}
                onKeyDown={event => submitProjectOnEnter(event, handleCreateProject)}
                placeholder="项目名称"
                aria-label="项目名称"
              />
              {createdProject && !projectActionTopicId && (
                <div role="alert">项目已创建，任务还没移入。可以重试移入，或稍后在项目里添加。</div>
              )}
              <div className="cc-new-task-actions">
                <button
                  type="button"
                  className="oc-btn oc-btn-default"
                  onClick={() => {
                    if (projectWrite.current) return;
                    setCreatedProject(null);
                    if (projectPickerTask) {
                      setShowCreateProject(false);
                      setNewProjectName('');
                    } else {
                      closeProjectDialog();
                    }
                  }}
                >
                  {projectPickerTask ? '返回' : '取消'}
                </button>
                <button
                  type="button"
                  className="oc-btn oc-btn-primary"
                  disabled={!newProjectName.trim() || Boolean(projectActionTopicId)}
                  onClick={handleCreateProject}
                >
                  {createdProject ? (projectActionTopicId ? '移入中…' : '重试移入') : '创建'}
                </button>
              </div>
            </div>
          </section>
        </div>,
        document.body,
      )}

      {editingProject && createPortal(
        <div className="name-dialog-overlay cc-new-task-overlay" onClick={closeProjectRename} onKeyDown={escapeDialog(closeProjectRename)}>
          <section className="name-dialog cc-new-task-dialog" role="dialog" aria-modal="true" aria-label="更改项目名称" onClick={(event) => event.stopPropagation()}>
            <header className="cc-new-task-header">
              <h3>更改项目名称</h3>
              <button type="button" className="cc-dialog-close" onClick={closeProjectRename} aria-label="关闭">
                <X size={18} />
              </button>
            </header>
            <div className="cc-new-task-body">
              <input
                autoFocus
                className="oc-auth-input cc-new-task-name"
                value={projectNameDraft}
                maxLength={128}
                onChange={(event) => setProjectNameDraft(event.target.value)}
                onKeyDown={event => submitProjectOnEnter(event, handleRenameProject)}
                placeholder="项目名称"
                aria-label="新的项目名称"
              />
              <div className="cc-new-task-actions">
                <button type="button" className="oc-btn oc-btn-default" disabled={Boolean(projectActionId)} onClick={closeProjectRename}>取消</button>
                <button
                  type="button"
                  className="oc-btn oc-btn-primary"
                  disabled={!projectNameDraft.trim() || projectNameDraft.trim() === String(editingProject.name || '').trim() || Boolean(projectActionId)}
                  onClick={handleRenameProject}
                >
                  保存
                </button>
              </div>
            </div>
          </section>
        </div>,
        document.body,
      )}

      {showCreateGroup && createPortal(
        <CreateGroup onClose={() => setShowCreateGroup(false)} onCreated={handleGroupCreated} />,
        document.body,
      )}
      {collaborationUpgradeTask && createPortal(
        <CreateGroup
          key={collaborationUpgradeTask.id}
          mode="task_upgrade"
          initialName={collaborationUpgradeTask.name}
          lockedMemberIds={[collaborationUpgradeTask.friendId]}
          onCreate={createCollaborationUpgrade}
          onCreated={handleCollaborationUpgradeCreated}
          onClose={() => setCollaborationUpgradeTask(null)}
        />,
        document.body,
      )}
      {showAddFriend && createPortal(
        <AddFriend currentUser={user} returnFocusRef={dialogReturnFocusRef} initialFocus={addFriendInitialFocus} onClose={() => setShowAddFriend(false)} onSent={() => loadAll()} />,
        document.body,
      )}
      {showAgentStore && createPortal(
        <AgentStoreModal
          returnFocusRef={dialogReturnFocusRef}
          initialAgentId={agentStoreInitialAgentId}
          initialCloudWorker={agentStoreInitialCloudWorker}
          onOpenAgentChat={(agent) => {
            setShowAgentStore(false);
            setAgentStoreInitialAgentId(null);
            setAgentStoreInitialCloudWorker(null);
            handleSelectAgent(agent);
          }}
          onOpenSkillHub={(agentId, agent) => {
            setShowAgentStore(false);
            setAgentStoreInitialAgentId(null);
            setAgentStoreInitialCloudWorker(null);
            onOpenSkillHub?.(agentId, agent);
          }}
          onOpenCloudArtifacts={(agentId, agent) => {
            setShowAgentStore(false);
            setAgentStoreInitialAgentId(null);
            setAgentStoreInitialCloudWorker(null);
            onOpenCloudArtifacts?.(agentId, agent);
          }}
          onClose={() => {
            setShowAgentStore(false);
            setAgentStoreInitialAgentId(null);
            setAgentStoreInitialCloudWorker(null);
          }}
          user={user}
          onBotsChanged={() => loadAll()}
        />,
        document.body,
      )}
      {mobileLinkAgent && createPortal(
        <MobileChannelBindModal
          agentUid={mobileLinkAgent.uid || mobileLinkAgent.id}
          agentName={mobileLinkAgent.display_name || mobileLinkAgent.username}
          onClose={() => setMobileLinkAgent(null)}
        />,
        document.body,
      )}
      {mobileLinkGroup && createPortal(
        <MobileChannelBindModal
          groupId={mobileLinkGroup.groupId}
          topicId={mobileLinkGroup.topicId}
          groupName={mobileLinkGroup.name}
          onClose={() => setMobileLinkGroup(null)}
        />,
        document.body,
      )}
    </>
  );
}

function onlineStatusFor(onlineUsers, uid, fallback = false) {
  if (!uid) return Boolean(fallback);
  if (onlineUsers && Object.prototype.hasOwnProperty.call(onlineUsers, uid)) {
    return Boolean(onlineUsers[uid]);
  }
  return Boolean(fallback);
}

function normalizedEntityIds(values) {
  const source = Array.isArray(values) ? values : [values];
  return [...new Set(source
    .flatMap((value) => Array.isArray(value) ? value : [value])
    .map((value) => String(value ?? '').trim())
    .filter((value) => value && value !== '0'))];
}

function taskAgentIdsFromPayload(item) {
  return normalizedEntityIds([
    item?.agentIds,
    item?.agent_ids,
    item?.agentId,
    item?.agent_id,
  ]);
}

function agentIdsForTask(chat, agentById) {
  const explicitAgentIds = taskAgentIdsFromPayload(chat);
  if (explicitAgentIds.length > 0) return explicitAgentIds;

  if (!chat?.isGroup && chat?.friendId) {
    return [String(chat.friendId)];
  }

  return normalizedEntityIds([chat?.memberIds, chat?.member_ids])
    .filter((agentId) => agentById.has(agentId));
}

function taskAgentOnlineSummary(chat, agentById, onlineUsers) {
  const agentIds = agentIdsForTask(chat, agentById);
  const onlineCount = agentIds.reduce((count, agentId) => {
    const agent = agentById.get(agentId);
    const isDirectTaskAgent = !chat?.isGroup && String(chat?.friendId || '') === agentId;
    const fallback = isDirectTaskAgent && chat?.isOnline !== undefined
      ? chat.isOnline
      : agent?.is_online;
    return count + Number(onlineStatusFor(onlineUsers, agentId, fallback));
  }, 0);
  return { agentCount: agentIds.length, onlineCount, isOnline: onlineCount > 0 };
}

const TaskAgentIcon = React.memo(function TaskAgentIcon({ chat, agentById, onlineUsers }) {
  const status = taskAgentOnlineSummary(chat, agentById, onlineUsers);
  const stateLabel = status.isOnline ? '在线' : '离线';
  const detail = status.agentCount === 0
    ? '未关联 Agent'
    : status.agentCount > 1
      ? `${status.onlineCount}/${status.agentCount} 个 Agent 在线`
      : `Agent ${stateLabel}`;
  return (
    <Zap
      size={14}
      className={`prefix cc-chat-row-icon cc-task-agent-icon ${status.isOnline ? 'online' : 'offline'}`}
      title={detail}
      aria-label={`Agent 任务，${detail}`}
    />
  );
});

const TaskRowTrailing = React.memo(function TaskRowTrailing({
  chat, menuKey, menuOpen, isPinned, showPin, showTime, status, time, onPin, onMenu,
}) {
  return (
    <SidebarRowTrailing actions={(
      <>
        {showPin && (
          <button
            type="button"
            className="v3-chat-item-action v3-history-pin-trigger"
            title={isPinned ? '取消置顶任务' : '置顶任务'}
            aria-label={`${isPinned ? '取消置顶任务' : '置顶任务'} ${chat.name}`}
            aria-pressed={isPinned}
            onClick={(event) => {
              event.stopPropagation();
              onPin(chat);
            }}
          >
            <Pin size={14} fill={isPinned ? 'currentColor' : 'none'} />
          </button>
        )}
        <button
          type="button"
          className="v3-chat-item-action v3-history-menu-trigger"
          title="任务操作"
          aria-label={`${chat.name} 更多操作`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={(event) => {
            event.stopPropagation();
            onMenu(menuOpen ? '' : menuKey, event.currentTarget);
          }}
        >
          <MoreHorizontal size={15} />
        </button>
      </>
    )}>
      <TaskRowStatusIndicator status={status} time={time} showTime={showTime} />
    </SidebarRowTrailing>
  );
});

function isOwnedAgent(agent) {
  return agent?.is_owner === true || agent?.relation === 'owner';
}

function isBotContact(contact) {
  return contact?.bot === true
    || contact?.is_bot === true
    || contact?.account_type === 'bot'
    || contact?.accountType === 'bot';
}

function numericUid(value) {
  const match = String(value ?? '').match(/(\d+)$/);
  return match ? Number(match[1]) : 0;
}

function addSetValue(previous, value) {
  const key = String(value || '').trim();
  if (!key || previous.has(key)) return previous;
  const next = new Set(previous);
  next.add(key);
  return next;
}

function removeSetValue(previous, value) {
  const key = String(value || '').trim();
  if (!key || !previous.has(key)) return previous;
  const next = new Set(previous);
  next.delete(key);
  return next;
}

function useUnexpiredTaskStatus(status) {
  const expiresAtMs = taskStatusExpiresMs(status);
  const [, setNowMs] = useState(() => Date.now());
  // Re-evaluate on every render: a renewed lease can arrive after the previous
  // lease's timer fired, and an already-expired replacement schedules no timer.
  const nowMs = Date.now();

  useEffect(() => {
    if (!expiresAtMs || expiresAtMs <= Date.now()) return undefined;
    const timer = window.setTimeout(
      () => setNowMs(Date.now()),
      Math.min(expiresAtMs - Date.now() + 50, 2147483647),
    );
    return () => window.clearTimeout(timer);
  }, [expiresAtMs]);

  const normalized = normalizeTaskStatus(status);
  if (!normalized || normalized.state === 'idle' || (expiresAtMs && expiresAtMs <= nowMs)) {
    return null;
  }
  return normalized;
}

function useCompletionMark(state) {
  const previous = useRef(state);
  const [visible, setVisible] = useState(false);
  useLayoutEffect(() => {
    const wasActive = previous.current === 'running' || previous.current === 'waiting';
    previous.current = state;
    if (!wasActive || state !== 'completed' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      return;
    }
    setVisible(true);
    const timer = setTimeout(() => setVisible(false), 950);
    return () => { clearTimeout(timer); setVisible(false); };
  }, [state]);
  return visible && state === 'completed';
}

function CompactTaskStatusIndicator({ status, className = '' }) {
  const normalized = useUnexpiredTaskStatus(status);
  const justCompleted = useCompletionMark(normalized?.state);
  if (!normalized) return null;

  const detail = normalized.summary || normalized.error;
  const indicatorClassName = (state) => [
    'cc-compact-task-status',
    className,
    state,
  ].filter(Boolean).join(' ');
  if (normalized.state === 'running' || normalized.state === 'waiting') {
    const label = normalized.state === 'waiting' ? '任务等待中' : '任务进行中';
    return (
      <span className={indicatorClassName('running')} title={detail || label} aria-label={label} role="status">
        <LoaderCircle size={17} strokeWidth={2.4} />
      </span>
    );
  }

  if (normalized.state === 'completed') {
    return (
      <span className={indicatorClassName('completed')} title={detail || '任务已完成'} aria-label="任务已完成" role="status">
        {justCompleted && <Check className="cc-task-confirmed" size={15} strokeWidth={2.5} />}
      </span>
    );
  }

  if (normalized.state === 'failed') {
    return (
      <span className={indicatorClassName('failed')} title={detail || '任务执行失败'} aria-label="任务执行失败" role="status" />
    );
  }

  if (normalized.state === 'cancelled' || normalized.state === 'stale') {
    const isStale = normalized.state === 'stale';
    const label = isStale ? '任务已自动中止' : '任务已中止';
    return (
      <span className={indicatorClassName(normalized.state)} title={detail || label} aria-label={label} role="status" />
    );
  }

  return null;
}

function TaskRowStatusIndicator({ status, time, showTime }) {
  const normalized = useUnexpiredTaskStatus(status);
  const justCompleted = useCompletionMark(normalized?.state);
  if (!normalized) {
    return showTime && time ? <span className="cc-chat-row-time">{time}</span> : null;
  }

  const detail = normalized.summary || normalized.error;
  if (normalized.state === 'running' || normalized.state === 'waiting') {
    const label = normalized.state === 'waiting' ? '任务等待中' : '任务进行中';
    return (
      <span className="cc-task-row-status running" data-state={normalized.state} title={detail || label} aria-label={label} role="status">
        <LoaderCircle size={15} strokeWidth={2.2} />
      </span>
    );
  }

  if (normalized.state === 'completed') {
    return (
      <span className="cc-task-row-status completed" title={detail || '任务已完成'} aria-label="任务已完成" role="status">
        {justCompleted ? <Check className="cc-task-confirmed" size={15} strokeWidth={2.5} />
          : <span className="cc-task-status-dot cc-task-status-dot--completed cc-task-completed-dot" />}
      </span>
    );
  }

  if (normalized.state === 'failed') {
    return (
      <span className="cc-task-row-status failed" title={detail || '任务执行失败'} aria-label="任务执行失败" role="status">
        <span className="cc-task-status-dot cc-task-status-dot--failed" />
      </span>
    );
  }

  if (normalized.state === 'cancelled' || normalized.state === 'stale') {
    const isStale = normalized.state === 'stale';
    const label = isStale ? '任务已自动中止' : '任务已中止';
    return (
      <span className={`cc-task-row-status ${normalized.state}`} title={detail || label} aria-label={label} role="status">
        <span className={`cc-task-status-dot cc-task-status-dot--${normalized.state}`} />
      </span>
    );
  }

  return showTime && time ? <span className="cc-chat-row-time">{time}</span> : null;
}

function normalizeTaskStatus(status) {
  if (!status || typeof status !== 'object') return null;
  const state = String(status.state || '').trim().toLowerCase();
  if (!state) return null;
  return {
    ...status,
    state,
    summary: String(status.summary || '').trim(),
    error: String(status.error || '').trim(),
  };
}

function isSidebarAgentSender(chat, sender, knownAgent) {
  return knownAgent || (chat.isBot && sender === numericUid(chat.friendId))
    || chat.agentIds?.some(id => numericUid(id) === sender)
    || sender === numericUid(chat.taskStatus?.source_uid);
}

function sidebarReplyActivity(chat, event, sender, now) {
  const previous = chat.taskProgress;
  const streamId = event.metadata?.stream_id || '';
  if (event.type === 'stream_cancel' || event.metadata?.stream_event === 'cancel') {
    return previous?.replyActivity && previous.source_uid === sender
      && (!streamId || !previous.streamId || previous.streamId === streamId) ? null : previous;
  }
  const active = resolvedSidebarTaskStatus(chat);
  const expires = taskStatusExpiresMs(active);
  if (['waiting', 'running'].includes(active?.state) && (!expires || expires > now)) {
    if (!active.replyActivity || (active.source_uid === sender && (!streamId || active.streamId === streamId)
      && expires - now > REPLY_ACTIVITY_TTL_MS / 2)) return previous;
  }
  const at = toTimeMs(event.created_at || event.ts) || now;
  if (at + REPLY_ACTIVITY_TTL_MS <= now || at < taskStatusUpdatedMs(chat.taskStatus)) return previous;
  return { topic_id: chat.id, source_uid: sender, run_id: event.metadata?.run_id || '',
    streamId: streamId || (previous?.source_uid === sender && previous.streamId) || '',
    replyActivity: true, state: 'running', updated_at: new Date(at).toISOString(), expires_at: new Date(at + REPLY_ACTIVITY_TTL_MS).toISOString() };
}

function sidebarTaskProgressFromMessage(chat, message, knownAgent) {
  const previous = chat.taskProgress || null;
  const sender = numericUid(message.from_uid ?? message.from);
  if (!sender || !isSidebarAgentSender(chat, sender, knownAgent)) return previous;
  const seq = Number(message.seq_id || message.seq || 0);
  if (seq && seq <= Number(chat.seq || 0)) return previous;
  // Arrival order is not execution order: only timestamped, new live progress
  // can contradict a completion. History and delayed tool results cannot.
  const timestamp = message.created_at || message.ts;
  const timeMs = toTimeMs(timestamp);
  let content = message.content;
  if (typeof content === 'string' && content.trim().startsWith('{')) {
    try { content = JSON.parse(content); } catch { /* Plain text is not progress. */ }
  }
  let blocks = message.content_blocks || (Array.isArray(content) ? content : content?.content_blocks || content?.contentBlocks);
  if (typeof blocks === 'string') {
    try { blocks = JSON.parse(blocks); } catch { blocks = []; }
  }
  // A late final tool result alone is not proof of another execution step.
  // Results may extend observed work, but only thinking/tool calls start it.
  const workingTypes = previous || ['running', 'waiting'].includes(chat.taskStatus?.state)
    ? ['thinking', 'tool_use', 'tool_result'] : ['thinking', 'tool_use'];
  const isProgress = [message.type, message.msg_type, content?.type].some(type => workingTypes.includes(type))
    || (Array.isArray(blocks) && blocks.some(block => workingTypes.includes(block?.type)))
    || isConversationProcessMessage({ ...message, content_blocks: blocks })
    || (typeof content === 'string' && content.trim().startsWith('AI文本:'));
  if (!isProgress) {
    const type = message.type || message.msg_type || content?.type || 'text';
    const run = message.metadata?.run_id || message.metadata?.runId;
    const stream = message.metadata?.stream_id;
    if (previous?.source_uid === sender && ['text', 'file', 'image'].includes(type)
      && (!previous.run_id || !run || previous.run_id === run)
      && (!previous.streamId || !stream || previous.streamId === stream)
      && ((previous.replyActivity && seq > 0) || (timeMs ? timeMs >= taskStatusUpdatedMs(previous) : seq > 0))) return null;
    return previous;
  }
  if (!timeMs) return previous;
  const progress = {
    topic_id: chat.id, source_uid: sender,
    run_id: String(message.metadata?.run_id || message.metadata?.runId || ''),
    state: 'running', updated_at: typeof timestamp === 'string' ? timestamp : new Date(timeMs).toISOString(),
    expires_at: new Date(timeMs + LIVE_TASK_PROGRESS_TTL_MS).toISOString(),
  };
  if (previous && compareTaskStatusUpdated(progress, previous) <= 0) return previous;
  if (isDismissibleTaskStatus(chat.taskStatus) && compareTaskStatusUpdated(progress, chat.taskStatus) <= 0) return previous;
  return progress;
}

function settleSidebarTaskProgress(progress, receipt) {
  if (!progress || !receipt) return progress;
  if (receipt.topic_id && receipt.topic_id !== progress.topic_id) return progress;
  if (numericUid(receipt.source_uid) !== numericUid(progress.source_uid)) return progress;
  if (receipt.run_id && progress.run_id && String(receipt.run_id) !== progress.run_id) return progress;
  if (progress.replyActivity && ['running', 'waiting'].includes(receipt.state)
    && (!taskStatusExpiresMs(receipt) || taskStatusExpiresMs(receipt) > Date.now())) return null;
  if (!isDismissibleTaskStatus(receipt)) return progress;
  return compareTaskStatusUpdated(receipt, progress) >= 0 ? null : progress;
}

function resolvedSidebarTaskStatus(chat) {
  const status = normalizeTaskStatus(chat?.taskStatus);
  if (['running', 'waiting'].includes(status?.state)
    && compareTaskStatusUpdated(status, chat?.taskProgress) >= 0) return status;
  // Keep transport receipts intact; newer execution evidence only changes the
  // displayed state until a matching terminal receipt confirms it has ended.
  return settleSidebarTaskProgress(chat?.taskProgress, status) || status;
}

function isDismissibleTaskStatus(status) {
  return ['completed', 'failed', 'cancelled', 'stale'].includes(normalizeTaskStatus(status)?.state);
}

function taskStatusDismissKey(status) {
  const normalized = normalizeTaskStatus(status);
  if (!normalized) return '';
  const runId = normalized.run_id || normalized.runId;
  if (runId) {
    return JSON.stringify([normalized.state, String(normalized.source_uid || normalized.sourceUid || ''), String(runId)]);
  }
  // Legacy publishers without run IDs still need distinct completion events.
  return [
    normalized.state,
    '',
    taskStatusUpdatedMs(normalized),
  ].map((value) => String(value)).join('|');
}

function visibleTaskStatus(status, dismissedTaskStatuses, topicId) {
  const normalized = normalizeTaskStatus(status);
  if (!normalized) return null;
  const dismissed = dismissedTaskStatuses?.[topicId];
  if (isDismissibleTaskStatus(normalized) && dismissed) {
    if (dismissed === taskStatusDismissKey(normalized)) return null;
    // Preserve existing read receipts written before stable run identities.
    // Those receipts included timestamps and summaries which differ on reload.
    const [state, runId, updatedAt] = typeof dismissed === 'string' ? dismissed.split('|') : [];
    const currentRunId = String(normalized.run_id || normalized.runId || '');
    if (state === normalized.state && (currentRunId
      ? runId === currentRunId
      : runId === '' && toTimeMs(updatedAt) === taskStatusUpdatedMs(normalized))) return null;
  }
  return normalized;
}

function isSameTaskRun(left, right) {
  const leftRun = left?.run_id || left?.runId;
  const rightRun = right?.run_id || right?.runId;
  return Boolean(leftRun && rightRun && leftRun === rightRun
    && String(left.source_uid || left.sourceUid || '') === String(right.source_uid || right.sourceUid || ''));
}

function reconcileConversationTaskStatuses(incoming, previous, requestedVersions, currentVersions) {
  const previousById = new Map(previous.map(chat => [chat.id, chat]));
  return incoming.map(chat => {
    const current = previousById.get(chat.id);
    if (!current) return chat;
    // A response requested before a live event must not roll that event back,
    // including when the response contains no task status at all.
    const receivedLiveUpdate = (currentVersions.get(chat.id) || 0) !== (requestedVersions?.get(chat.id) || 0);
    const sameRun = isSameTaskRun(current.taskStatus, chat.taskStatus);
    // These are topic aggregate revisions, including when the selected run
    // changes. A stale snapshot from another run must not replace live work.
    const olderStatus = chat.taskStatus && current.taskStatus
      && compareTaskStatusUpdated(chat.taskStatus, current.taskStatus) < 0;
    const reopensFinishedRun = sameRun && isDismissibleTaskStatus(current.taskStatus) && !isDismissibleTaskStatus(chat.taskStatus);
    if (!receivedLiveUpdate && !olderStatus && !reopensFinishedRun) return {
      ...chat,
      seq: Math.max(Number(chat.seq || 0), Number(current.seq || 0)),
      taskProgress: settleSidebarTaskProgress(current.taskProgress, chat.taskStatus),
    };
    return {
      ...chat,
      taskStatus: current.taskStatus,
      taskProgress: current.taskProgress,
      seq: Math.max(Number(chat.seq || 0), Number(current.seq || 0)),
      lastTimeMs: Math.max(chat.lastTimeMs || 0, current.lastTimeMs || 0),
    };
  });
}

function taskStatusUpdatedMs(status) {
  return toTimeMs(status?.updated_at || status?.updatedAt);
}

function compareTaskStatusUpdated(left, right) {
  const milliseconds = taskStatusUpdatedMs(left) - taskStatusUpdatedMs(right);
  if (milliseconds) return milliseconds;
  // PostgreSQL aggregate revisions can differ by a microsecond. Date parsing
  // truncates those digits, which otherwise lets an older terminal event win.
  const fraction = (status) => String(status?.updated_at || status?.updatedAt || '')
    .match(/\.(\d+)(?:Z|[+-]\d{2}:?\d{2})$/i)?.[1]?.slice(3, 9).padEnd(6, '0') || '000000';
  return fraction(left).localeCompare(fraction(right));
}

function taskStatusExpiresMs(status) {
  return toTimeMs(status?.expires_at || status?.expiresAt);
}

function conversationSummaryToChat(item) {
  const createdAtMs = toTimeMs(item.created_at);
  const lastTimeMs = toTimeMs(item.last_time) || createdAtMs;
  return {
    id: item.id,
    friendId: item.friend_id,
    groupId: item.group_id,
    name: item.name,
    preview: item.preview || '',
    time: lastTimeMs ? formatSidebarTime(lastTimeMs) : '',
    lastTimeMs,
    createdAtMs,
    isGroup: item.is_group,
    avatar_url: item.avatar_url,
    isBot: item.is_bot,
    hasBot: Boolean(item.has_bot || item.is_agent_group),
    isAgentTask: Boolean(item.is_agent_task || item.kind === 'agent_task'),
    memberCount: Number(item.member_count || 0),
    agentIds: taskAgentIdsFromPayload(item),
    memberIds: normalizedEntityIds(item.member_ids || item.memberIds),
    isOnline: item.is_online,
    notificationsMuted: Boolean(item.notifications_muted),
    seq: item.latest_seq || 0,
    taskStatus: normalizeTaskStatus(item.task_status),
    projectId: Number(item.project_id) > 0 ? Number(item.project_id) : 0,
    projectName: item.project_name || '',
  };
}

function mergeGroupsWithConversations(groups, groupConversations) {
  const byTopic = new Map();
  for (const group of groups || []) {
    const normalized = normalizeGroupListItem(group);
    if (normalized) byTopic.set(normalized.id, normalized);
  }
  for (const chat of groupConversations || []) {
    const normalized = normalizeGroupListItem(chat);
    if (!normalized) continue;
    const existing = byTopic.get(normalized.id) || {};
    const normalizedSortTime = conversationSortTime(normalized);
    const existingSortTime = conversationSortTime(existing);
    const preserveExistingTime = !normalizedSortTime && existingSortTime;
    byTopic.set(normalized.id, {
      ...existing,
      ...normalized,
      owner_id: normalized.owner_id ?? existing.owner_id,
      avatar_url: normalized.avatar_url ?? existing.avatar_url,
      hasBot: Boolean(existing.hasBot || normalized.hasBot),
      isAgentTask: Boolean(existing.isAgentTask || normalized.isAgentTask),
      memberCount: normalized.memberCount || existing.memberCount || 0,
      agentIds: normalizedEntityIds([existing.agentIds, normalized.agentIds]),
      memberIds: normalizedEntityIds([existing.memberIds, normalized.memberIds]),
      time: normalized.time || existing.time || '',
      lastTimeMs: preserveExistingTime ? existing.lastTimeMs : normalized.lastTimeMs,
      createdAtMs: normalized.createdAtMs || existing.createdAtMs,
    });
  }
  return sortConversationsByRecent(Array.from(byTopic.values()));
}

function normalizeGroupListItem(item) {
  if (!item) return null;
  const groupId = item.groupId || item.group_id || numericGroupIdFromTopic(item.id) || item.id;
  const name = item.name;
  if (!groupId || !name) return null;
  const id = String(item.id || '').startsWith('grp_') ? item.id : `grp_${groupId}`;
  const createdAtMs = toTimeMs(item.createdAtMs || item.created_at);
  const lastTimeMs = toTimeMs(item.lastTimeMs || item.last_time) || createdAtMs;
  return {
    ...item,
    id,
    groupId,
    owner_id: item.owner_id,
    name,
    isGroup: true,
    isAgentTask: Boolean(item.isAgentTask || item.is_agent_task || item.kind === 'agent_task'),
    hasBot: Boolean(item.hasBot || item.has_bot || item.is_agent_group),
    memberCount: Number(item.memberCount || item.member_count || 0),
    agentIds: taskAgentIdsFromPayload(item),
    memberIds: normalizedEntityIds(item.memberIds || item.member_ids),
    projectId: projectIdFor(item),
    avatar_url: item.avatar_url,
    preview: item.preview || '',
    time: item.time || (lastTimeMs ? formatSidebarTime(lastTimeMs) : ''),
    lastTimeMs,
    createdAtMs,
    seq: item.seq || 0,
    taskStatus: normalizeTaskStatus(item.taskStatus || item.task_status),
    notificationsMuted: Boolean(item.notificationsMuted ?? item.notifications_muted),
  };
}

function numericGroupIdFromTopic(topicId) {
  const match = String(topicId || '').match(/^grp_(\d+)$/);
  return match ? Number(match[1]) : 0;
}

function sortConversationsByRecent(items) {
  return [...items].sort(conversationRecentLess);
}

function isHistoryTask(chat) {
  const kind = conversationKind(chat);
  return kind === 'solo_agent' || kind === 'multi_agent';
}

function conversationKind(chat) {
  if (!chat?.isGroup) return chat?.isBot ? 'solo_agent' : 'friend';
  const memberCount = Number(chat.memberCount || 0);
  const includesAgent = Boolean(chat.isAgentTask || chat.hasBot);

  if (includesAgent) {
    return memberCount > 2 ? 'multi_agent' : 'solo_agent';
  }
  return memberCount === 1 ? 'solo_agent' : 'multi_agent';
}

function projectIdFor(chat) {
  for (const value of [chat?.projectId, chat?.project_id]) {
    const projectId = Number(value);
    if (Number.isFinite(projectId) && projectId > 0) return projectId;
  }
  return 0;
}

function sortConversationsWithPins(items, pinnedTopicIds) {
  return [...items].sort((left, right) => {
    const leftPinned = pinnedTopicIds?.has(String(left.id));
    const rightPinned = pinnedTopicIds?.has(String(right.id));
    if (leftPinned !== rightPinned) return leftPinned ? -1 : 1;
    return conversationRecentLess(left, right);
  });
}

function conversationRecentLess(left, right) {
  const leftTime = conversationSortTime(left);
  const rightTime = conversationSortTime(right);
  if (leftTime !== rightTime) return rightTime - leftTime;

  const leftSeq = Number(left.seq || 0);
  const rightSeq = Number(right.seq || 0);
  if (leftSeq !== rightSeq) return rightSeq - leftSeq;

  if (Boolean(left.isGroup) !== Boolean(right.isGroup)) {
    return left.isGroup ? -1 : 1;
  }
  if (left.groupId && right.groupId && String(left.groupId) !== String(right.groupId)) {
    return Number(right.groupId) - Number(left.groupId);
  }
  if (left.friendId && right.friendId && String(left.friendId) !== String(right.friendId)) {
    return Number(right.friendId) - Number(left.friendId);
  }
  return String(left.name || '').localeCompare(String(right.name || ''));
}

function conversationSortTime(item) {
  return toTimeMs(item?.lastTimeMs || item?.last_time || item?.createdAtMs || item?.created_at);
}

function toTimeMs(value) {
  if (!value) return 0;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : 0;
  }
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

function p2pTopicId(uid1, uid2) {
  let u1 = parseInt(uid1, 10);
  let u2 = parseInt(uid2, 10);
  if (u1 > u2) [u1, u2] = [u2, u1];
  return `p2p_${u1}_${u2}`;
}

function agentIdentity(agent) {
  const username = agent?.username ? `@${agent.username}` : '';
  const uid = agent?.uid || agent?.id ? `uid ${agent.uid || agent.id}` : '';
  return [username, uid].filter(Boolean).join(' · ');
}

function userSearchText(user) {
  return [
    user?.display_name,
    user?.username,
    user?.id,
    user?.uid,
  ].filter(Boolean).join(' ').toLowerCase();
}

function normalizeCreatedGroup(created) {
  if (!created) return null;
  const rawGroup = created.group || {};
  const id = rawGroup.id || created.group_id;
  const name = rawGroup.name || created.name;
  if (!id || !name) return null;
  return {
    ...rawGroup,
    id,
    name,
    owner_id: rawGroup.owner_id,
    avatar_url: rawGroup.avatar_url || created.avatar_url || '',
    created_at: rawGroup.created_at || created.created_at || new Date().toISOString(),
    has_bot: rawGroup.has_bot || created.has_bot || false,
    member_count: Number(rawGroup.member_count || created.member_count || 0),
    agent_ids: taskAgentIdsFromPayload(rawGroup).length > 0
      ? taskAgentIdsFromPayload(rawGroup)
      : taskAgentIdsFromPayload(created),
    member_ids: normalizedEntityIds(rawGroup.member_ids || created.member_ids),
    kind: rawGroup.kind || created.kind || 'standard',
    is_agent_task: Boolean(rawGroup.is_agent_task || created.is_agent_task),
  };
}

function groupToConversation(group) {
  const createdAtMs = toTimeMs(group.created_at);
  return {
    id: `grp_${group.id}`,
    groupId: group.id,
    name: group.name,
    preview: '',
    time: createdAtMs ? formatSidebarTime(createdAtMs) : '',
    lastTimeMs: createdAtMs,
    createdAtMs,
    isGroup: true,
    avatar_url: group.avatar_url,
    hasBot: Boolean(group.has_bot || group.is_agent_group),
    isAgentTask: Boolean(group.is_agent_task || group.kind === 'agent_task'),
    memberCount: Number(group.member_count || 0),
    agentIds: taskAgentIdsFromPayload(group),
    memberIds: normalizedEntityIds(group.member_ids),
    seq: 0,
  };
}

function friendToConversation(currentUid, friend) {
  return {
    id: p2pTopicId(currentUid, friend.id),
    friendId: friend.id,
    name: friend.display_name || friend.username,
    preview: '',
    time: '',
    isGroup: false,
    avatar_url: friend.avatar_url,
    isBot: friend.bot,
    seq: 0,
  };
}

function isTransientStreamEvent(data) {
  return ['stream_delta', 'stream_cancel'].includes(data?.type)
    || ['delta', 'cancel'].includes(data?.metadata?.stream_event);
}

const MAX_SIDEBAR_PREVIEW_LENGTH = 200;

function truncateSidebarPreview(value) {
  const text = String(value || '');
  return text.length > MAX_SIDEBAR_PREVIEW_LENGTH ? text.slice(0, MAX_SIDEBAR_PREVIEW_LENGTH) : text;
}

function summarizeMessage(message) {
  if (!message) return '';
  if (typeof message.content === 'string') {
    try {
      const parsed = JSON.parse(message.content);
      if (parsed?.type === 'file') return truncateSidebarPreview(parsed?.payload?.name || '[文件]');
      if (parsed?.type === 'image') return '[图片]';
    } catch (err) {
      return truncateSidebarPreview(message.content);
    }
    return truncateSidebarPreview(message.content);
  }
  if (message.content?.type === 'file') return truncateSidebarPreview(message.content?.payload?.name || '[文件]');
  if (message.content?.type === 'image') return '[图片]';
  return truncateSidebarPreview(message.content?.text || '');
}
