import { referenceDraft, takeSelection } from '../utils/creation-reference';
import { ownedTaskAgent, taskModelEnabled } from '../utils/tide-model-policy';
import { journalKey, useJournal } from '../utils/tide-journal';
import { Sparkles as TitleSparkle } from 'lucide-react';
import React, { lazy, Suspense, useState, useEffect, useCallback, useRef, useMemo, useSyncExternalStore } from 'react';
import { RecoverableChunkErrorBoundary } from '../components/chunk-error-boundary';
import { describeResourceLoadError } from '../utils/request-error';
import { createComposerQueueStore } from '../widgets/composer-queue';
import { clearOfficeVersionsForUser } from '../office/version-binding';
import { trackBetaOpsClick, useBetaOpsPage } from '../utils/beta-ops';
import { createPortal, flushSync } from 'react-dom';
import { api, resolveMediaURL, setToken, getToken, getAuthRevision, isCurrentAuthSession, getPushCleanupRegistrationIDs, connectWS, reconnectWS, disconnectWS, sendWSActiveTopic, sendWSPageFocus, sendWSPageVisibility } from '../api';
import { enqueuePushOperation } from '../utils/push-operation';
import { pushTabCoordinator } from '../utils/push-tab-coordination';
import { createSingleFlightRunner } from '../utils/single-flight-runner';
import { cleanupPushForSession } from '../utils/push-session-cleanup';
import t from '../i18n';
import { TideAccount, TideGreeting, TideRail, TideBrand, TideSky } from '../widgets/tide-lazy';
import { useTideScene } from '../utils/tide-scene';
import ChatListView from './sidepanel-view';
import FriendsView from './friends-view';
import MessagesView from './messages-view';
import SearchOverlay from './search-overlay';
import { RecentAppTrigger } from '../widgets/sidebar-access';
import { quickActions, useTaskJourney } from '../widgets/task-journey';
import AgentEntryBindView from './agent-entry-bind-view';
import ChannelDeviceLinkView from './channel-device-link-view';
import EmptyTaskComposer from '../widgets/empty-task-composer';
import SidebarResizeHandle, {
  MIN_APP_SIDEBAR_WIDTH,
  clampSidebarWidth,
  getSidebarMaxWidth,
  loadSidebarWidth,
  saveSidebarWidth,
} from '../widgets/sidebar-resizer';
import ProfileEditor from '../widgets/profile-editor';
import { otherAccounts, takeSwitchError } from '../utils/account-sessions';
import { UserReferralsDialog } from '../widgets/user-referrals-panel';
import AgentSettingsMenu from '../widgets/agent-settings-menu';
import FeedbackModal from '../widgets/feedback-modal';
import DesktopConnectModal from '../widgets/desktop-connect-modal';
import { AnchoredGuideLoupe } from '../widgets/guide-loupe';
import { useAppReviewUnload } from '../utils/use-app-review-unload';
import RelayAccessModal from '../widgets/plans/catsco-plans-modal';
import CloudArtifactsPanel from '../widgets/cloud-artifacts-panel';
import StandaloneCloudArtifactsPanel from '../widgets/standalone-cloud-artifacts-panel';
import ArtifactQuickPicker from '../widgets/artifact-quick-picker';
import RelayAdminButton from '../widgets/relay-admin-button';
import EditableConversationTitle from '../widgets/editable-conversation-title';
import IdentityOnboarding from '../components/identity-onboarding';
import LiquidFlowBackground, {
  shouldMountLiquidFlowBackground,
} from '../components/liquid-flow-background';
import { useFeedback } from '../components/feedback-system';
import ArtifactFullscreenViewer from './artifact-fullscreen-viewer';
import KnowledgeWikiView from './knowledge-wiki-view';
import { ARTIFACT_VIEWER_PATH, artifactViewerReturnURL } from '../artifact-preview-coordinator';
import Avatar from '../widgets/avatar';
import LoadingState from '../widgets/loading-state';
import SlidingSegments from '../widgets/sliding-segments';

import BotModelSelector, {
  describeModelApplyError,
  describeModelConfigRequestError,
} from '../widgets/bot-model-selector';
import {
  formatRelayUsagePill,
  relayUsageTone,
  resolveConversationModelDisplay,
  resolveCurrentModelName,
} from '../utils/relay-usage';
import {
  normalizeActiveTopic,
  readStoredTopic,
  shouldForgetStoredTopic,
  writeStoredTopic,
} from '../utils/active-topic';
import {
  applyScopedModelUpdate,
  resolveScopedModelState,
} from '../utils/conversation-model-state';
import { createAgentTaskTopicRecord, rememberLastTaskAgent } from '../utils/agent-task-topic';
import { createPublicationRepairTopic } from '../utils/skillhub-publication-repair';
import { createDraftTaskCoordinator } from '../utils/draft-task-coordinator';
import { formatEmptyTaskGreeting, taskAgentName } from '../utils/empty-task-greeting';
import {
  clearStoredUserProfile,
  normalizeUserProfile,
  readStoredUserProfile,
  writeStoredUserProfile,
} from '../utils/user-profile';
import {
  DEFAULT_YEAR_REVIEW_YEAR,
  resolveYearReviewEntry,
} from '../utils/year-review';
import {
  THEME_STORAGE_KEY,
  isLiquidTheme,
  isLiquidThemeUnlocked,
  normalizeTheme,
  saveLiquidThemeUnlock,
  applyDocumentTheme,
  verifyLiquidThemePassword,
} from '../utils/theme-access';
import {
  readStorageValue,
  removeStorageValue,
  writeStorageValue,
} from '../utils/storage-access';
import {
  firstVisitTourStorageKey,
  WORKSPACE_ONBOARDING_DISMISSED_VALUE,
  workspaceOnboardingStorageKey,
} from '../utils/workspace-onboarding';
import {
  clearPersistedComposerDrafts,
  createComposerDraftStore,
  firstSendStorageKey,
  NEW_TASK_DRAFT_KEY,
  persistComposerDraftStore,
  invalidateComposerDraftRevision,
  readComposerInputDraft,
  readComposerAttachmentDraft,
  readComposerPhoneUploadSession,
  readComposerTaskContextDraft,
  writeComposerInputDraft,
  writeComposerAttachmentDraft,
  writeComposerPhoneUploadSession,
  writeComposerTaskContextDraft,
} from '../utils/composer-draft-storage';
import {
  collectSkillHubUpdateSummary,
  createEmptySkillHubUpdateSummary,
  SKILLHUB_UPDATE_REFRESH_INTERVAL_MS,
} from '../utils/skillhub-update-summary';
import {
  authenticationRedirectPath,
  isKnowledgeWikiPathname,
  isNameOnboardingPathname,
  navigateBrowserPath,
  postAuthenticationPathFromSearch,
} from '../utils/auth-routes';
import { COMPUTE_CONFIRM_PATH } from './compute-confirm-retired';
import { ArrowLeft, ArrowRightLeft, BookOpen, CalendarRange, Compass, Frown, KeyRound, Settings2, LogOut, ShieldCheck, UserRound, UserRoundPlus, Users } from 'lucide-react';
import { AppsGrid, Laptop, MoreHorizontal, Package, Plus, Search, Settings, SidebarClose, SidebarOpen } from '../widgets/desktop-icons';
import './workspace-styles';
import CloudArtifactsPreview from '../dev/cloud-artifacts-preview';
import { isTablePreview, tablePreviewEnabled } from '../dev/table-preview-route';

const TablePreview = tablePreviewEnabled ? lazy(() => import('../dev/table-preview')) : null;

// Keep the active conversation eager; fetch secondary tools only when opened.
// Chunk failures still use the app's existing WorkspaceLoadErrorBoundary.
const RelayAdminPanel = lazy(() => import('./relay-admin-panel'));
const AccountSwitcher = lazy(() => import('../widgets/account-switcher'));
const ServiceAgentsPanel = lazy(() => import('./service-agents-panel'));
const MobileUploadView = lazy(() => import('./mobile-upload-view'));
// Old confirmation links still exist in chat history; this page explains where
// confirmation moved instead of dropping the visitor on an unrelated screen.
const ComputeConfirmRetired = lazy(() => import('./compute-confirm-retired'));
const WORKSPACE_VIEWS = ['chats', 'apps', 'skillhub', 'personal-home'];
function restoredView(uid) {
  const entry = window.history.state?.ccView;
  return uid && entry?.uid === uid && WORKSPACE_VIEWS.includes(entry.view) ? entry.view : 'chats';
}

function FeatureLoadBoundary({ view, onBack, children }) {
  return (
    <RecoverableChunkErrorBoundary resetKey={view} fallback={
      <div className="cc-workspace-loading cc-workspace-loading-error">
        <p role="alert">这个页面暂时没加载成功，其他功能仍可使用。</p>
        <div className="cc-new-task-actions">
          <button className="oc-btn oc-btn-default" type="button" onClick={onBack}>返回聊天</button>
          <button className="oc-btn oc-btn-primary" type="button" onClick={() => window.location.reload()}>重新加载页面</button>
        </div>
      </div>
    }>
      {children}
    </RecoverableChunkErrorBoundary>
  );
}

function LazyPanel({ label, onFailure, loading = null, children }) {
  const feedback = useFeedback();
  const handleFailure = () => {
    onFailure?.();
    if (label) feedback.notify({
      tone: 'warning',
      dedupeKey: `lazy-panel-${label}`,
      message: `${label}加载失败，请保存当前内容后刷新页面。`,
    });
  };
  return (
    <RecoverableChunkErrorBoundary onRecoverableError={handleFailure}>
      <Suspense fallback={loading}>{children}</Suspense>
    </RecoverableChunkErrorBoundary>
  );
}

function shortcutBlocked(event) {
  return event.defaultPrevented || event.isComposing || event.keyCode === 229
    || Boolean(document.querySelector('[aria-modal="true"]:not([hidden]), dialog[open]'));
}

const SkillHubView = lazy(() => import('./skillhub-view'));
const AppsView = lazy(() => import('./apps-view'));
const loadPersonalWorkbench = () => import('./personal-workbench-app');
const PersonalWorkbenchApp = lazy(loadPersonalWorkbench);
const GroupSettings = lazy(() => import('../widgets/group-settings'));
const WorkflowRichMediaDemo = lazy(() => import('./workflow-rich-media-demo'));
const WorkspaceOnboardingCard = lazy(() => import('../widgets/workspace-onboarding-card'));
const FirstVisitSettings = lazy(() => import('../dev/first-visit-settings'));
const YearReviewModal = lazy(() => import('./year-review-modal'));
const YearReviewInvitation = lazy(() => import('../widgets/year-review-invitation'));

export function SecondaryViewLoading({ label, kind }) {
  if (kind) return <LoadingState kind={kind} label={label} className="cc-secondary-view-loading" />;
  return <div className="v3-empty-state" role="status" aria-live="polite">正在加载{label}…</div>;
}

const TABS = {
  CHATS: 'chats'
};
const APP_SIDEBAR_COLLAPSED_STORAGE_KEY = 'cc_app_sidebar_collapsed_v1';
// Accounts created before this rollout remain manual-only: the computer Logo can
// always reopen the guide without treating a storage reset as a new signup.
export const DEFAULT_WORKSPACE_ONBOARDING_COHORT_START = '2026-09-18T00:00:00Z';
const WORKSPACE_ONBOARDING_COHORT_START = resolveWorkspaceOnboardingCohortStart(
  import.meta.env.VITE_WORKSPACE_ASSISTANT_GUIDE_COHORT_START,
);
const DEFAULT_MODEL_NAME = 'MiniMax-M2.7';
const DEV_PREVIEW_ENABLED = import.meta.env.DEV && import.meta.env.VITE_DEV_BYPASS_AUTH === 'true';
const DEV_PREVIEW_UID = Number(import.meta.env.VITE_DEV_PREVIEW_UID || 100);
const DEV_PREVIEW_ACCOUNT = import.meta.env.VITE_DEV_PREVIEW_ACCOUNT || 'ui-reviewer';
const DEV_PREVIEW_PASSWORD = import.meta.env.VITE_DEV_PREVIEW_PASSWORD || 'demo123456';
const requestedThemePreview = import.meta.env.DEV
  ? new URLSearchParams(window.location.search).get('theme_preview')
  : '';
const TideRooms = lazy(() => import('../widgets/tide-rooms'));
const TideExhibition = lazy(() => import('../widgets/tide-exhibition'));
const TideLab = import.meta.env.VITE_QINGJIAN_DEMO === '1' ? lazy(() => import('../dev/tide-lab')) : null;
const DEV_THEME_PREVIEW = ['light', 'dark', 'liquid', 'liquid-green', 'tide'].includes(requestedThemePreview)
  ? requestedThemePreview
  : '';
const DEV_PREVIEW_USER = {
  uid: 'local-preview',
  username: 'preview',
  email: '',
  display_name: '本地预览',
  avatar_url: '',
  account_type: 'human',
};

export function shouldOpenProfileSettingsDirectly(viewportWidth) {
  return Number(viewportWidth) <= 768;
}

export function buildMobileModelInfo(currentModelName, agentModelState, relayUsageSummary) {
  const modelDisplay = resolveConversationModelDisplay(currentModelName, agentModelState);
  if (!modelDisplay) return null;

  const summary = agentModelState?.isBot ? agentModelState.summary : relayUsageSummary;
  return {
    model: modelDisplay.model || currentModelName,
    quota: formatRelayUsagePill(summary, { customLabel: '自备模型', showModel: false }),
    tone: relayUsageTone(summary),
    title: modelDisplay.title || `当前使用的模型：${currentModelName}`,
  };
}

export function getMobileSidebarWidth(viewportWidth) {
  return Math.min(Number(viewportWidth) * 0.78, 320);
}

export function resolveInitialUser({
  themePreview = '',
  previewEnabled = false,
  token = '',
  savedUser = null,
} = {}) {
  const authenticatedUser = token ? normalizeUserProfile(savedUser) : null;
  if (authenticatedUser) return authenticatedUser;
  if (themePreview) return { ...DEV_PREVIEW_USER, uid: 'theme-preview' };
  if (previewEnabled || !token) return null;
  return null;
}

export function cloudArtifactNotificationToast(message) {
  if (message?.notification?.type !== 'cloud_artifact_shared') return null;
  return {
    tone: 'info',
    message: '有新文件在云端共享',
  };
}

export function commitPreviewSession(session, {
  writeProfile = writeStoredUserProfile,
  setSessionToken = setToken,
} = {}) {
  const previewUser = normalizeUserProfile(session) || {
    ...DEV_PREVIEW_USER,
    uid: DEV_PREVIEW_UID,
  };
  const storedPreviewUser = writeProfile(previewUser);
  if (!storedPreviewUser) return null;
  setSessionToken(session.token);
  return storedPreviewUser;
}

function getInitialUser() {
  const token = getToken();
  return resolveInitialUser({
    themePreview: DEV_THEME_PREVIEW,
    previewEnabled: DEV_PREVIEW_ENABLED,
    token,
    savedUser: token ? readStoredUserProfile() : null,
  });
}

const SESSION_RESTORE_TIMEOUT_MS = 10_000;

function SessionRestoreFallback({ error, onRetry }) {
  if (error) {
    return (
      <main className="cc-workspace-loading cc-workspace-loading-error">
        <p role="alert">{error}</p>
        <button type="button" className="oc-auth-btn cc-workspace-loading-retry" onClick={onRetry}>
          重试
        </button>
      </main>
    );
  }

  return (
    <main className="cc-workspace-loading" aria-busy="true">
      <span className="cc-workspace-loading-indicator" aria-hidden="true" />
      <span role="status">正在恢复登录状态…</span>
    </main>
  );
}

function loadAppSidebarCollapsed() {
  return readStorageValue(APP_SIDEBAR_COLLAPSED_STORAGE_KEY) === 'true';
}

function saveAppSidebarCollapsed(collapsed) {
  writeStorageValue(APP_SIDEBAR_COLLAPSED_STORAGE_KEY, collapsed ? 'true' : 'false');
}

export function parseWorkspaceOnboardingTimestamp(value) {
  if (typeof value !== 'string') return null;
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{0,8}[1-9]))?Z$/);
  if (!match) return null;

  const [, yearText, monthText, dayText, hourText, minuteText, secondText, fraction = ''] = match;
  const timestamp = Date.parse(`${yearText}-${monthText}-${dayText}T${hourText}:${minuteText}:${secondText}Z`);
  if (!Number.isFinite(timestamp)) return null;
  const date = new Date(timestamp);
  const [year, month, day, hour, minute, second] = [
    yearText, monthText, dayText, hourText, minuteText, secondText,
  ].map(Number);
  if (date.getUTCFullYear() !== year
    || date.getUTCMonth() + 1 !== month
    || date.getUTCDate() !== day
    || date.getUTCHours() !== hour
    || date.getUTCMinutes() !== minute
    || date.getUTCSeconds() !== second) return null;

  return (BigInt(timestamp) * 1_000_000n) + BigInt(fraction.padEnd(9, '0') || '0');
}

export function resolveWorkspaceOnboardingCohortStart(configuredStart) {
  return parseWorkspaceOnboardingTimestamp(configuredStart) === null
    ? DEFAULT_WORKSPACE_ONBOARDING_COHORT_START
    : configuredStart;
}

export function isWorkspaceOnboardingNewUser(user, cohortStart = WORKSPACE_ONBOARDING_COHORT_START) {
  const createdAt = parseWorkspaceOnboardingTimestamp(user?.created_at);
  const rolloutAt = parseWorkspaceOnboardingTimestamp(cohortStart);
  return createdAt !== null && rolloutAt !== null && createdAt >= rolloutAt;
}

export function shouldShowWorkspaceOnboarding(user, cohortStart) {
  const key = workspaceOnboardingStorageKey(user?.uid);
  return isWorkspaceOnboardingNewUser(user, cohortStart)
    && Boolean(key)
    && readStorageValue(key) !== WORKSPACE_ONBOARDING_DISMISSED_VALUE;
}

export function shouldDeferWorkspaceOnboarding({
  channelDeviceLink = false,
  channelAccountLink = false,
  relayLinkPending = false,
  yearReviewLinkPending = false,
} = {}) {
  return channelDeviceLink || channelAccountLink || relayLinkPending || yearReviewLinkPending;
}

function isInvalidSessionError(error) {
  return error?.status === 401 || error?.status === 403 || error?.status === 404;
}

function taskContextMatches(context, next) {
  const contextAgentID = context?.agent?.uid ?? context?.agent?.id;
  const nextAgentID = next?.agent?.uid ?? next?.agent?.id;
  return Boolean(context && next)
    && String(contextAgentID || '') === String(nextAgentID || '')
    && Number(context.projectId || 0) === Number(next.projectId || 0)
    && (context.deviceId || '') === (next.deviceId || '')
    && String(context.projectName || '') === String(next.projectName || '');
}

function hasNewTaskDraftPayload(store) {
  return Boolean(
    readComposerInputDraft(store, NEW_TASK_DRAFT_KEY).trim()
    || readComposerAttachmentDraft(store, NEW_TASK_DRAFT_KEY).length
    || readComposerPhoneUploadSession(store, NEW_TASK_DRAFT_KEY)?.session_id,
  );
}

export function resetComposerDraftStore(draftStoreRef) {
  draftStoreRef.current?.deactivate?.();
  const nextStore = createComposerDraftStore();
  draftStoreRef.current = nextStore;
  return nextStore;
}

export default function TinodeWeb({ location = window.location } = {}) {
  const { pathname = '/', search = '' } = location;
  if (pathname === ARTIFACT_VIEWER_PATH) {
    return <ArtifactFullscreenViewer location={location} />;
  }
  if (isKnowledgeWikiPathname(pathname)) {
    return <KnowledgeWikiView location={location} />;
  }
  if (pathname === COMPUTE_CONFIRM_PATH) {
    return (
      <Suspense fallback={<SecondaryViewLoading label="算力任务确认" />}>
        <ComputeConfirmRetired search={search} />
      </Suspense>
    );
  }
  const mobileUploadMatch = pathname.match(/^\/mobile-upload\/([^/]+)$/);
  if (mobileUploadMatch) {
    return (
      <Suspense fallback={<SecondaryViewLoading label="手机上传" />}>
        <MobileUploadView sessionId={decodeURIComponent(mobileUploadMatch[1])} />
      </Suspense>
    );
  }

  const demoParams = new URLSearchParams(search);
  if (isTablePreview(location) && !getToken()) {
    return <Suspense fallback={<SecondaryViewLoading label="正在打开表格" />}><TablePreview /></Suspense>;
  }
  const showCloudArtifactsDemo = import.meta.env.DEV && demoParams.get('cloud_artifacts_demo') === '1';
  if (showCloudArtifactsDemo) {
    return <CloudArtifactsPreview />;
  }

  const showWorkflowDemo = demoParams.get('workflow_demo') === '1';
  if (showWorkflowDemo) {
    return (
      <Suspense fallback={<SecondaryViewLoading label="演示" />}>
        <WorkflowRichMediaDemo />
      </Suspense>
    );
  }

  return <TinodeWebApp location={location} />;
}

function relayReportPathFromLocation(pathname, search) {
  if (pathname !== '/') return null;
  const params = new URLSearchParams(search);
  if (params.get('relay_report') !== '1') return null;
  const view = params.get('beta_view');
  if (view !== 'overview' && view !== 'orders') return null;

  const query = new URLSearchParams({ beta_view: view });
  const filters = view === 'overview'
    ? ['from_day', 'to_day', 'channel', 'metric']
    : ['from_day', 'to_day', 'kind'];
  for (const filter of filters) {
    const value = params.get(filter);
    if (value) query.set(filter, value);
  }
  return `/local/pricing-analytics?${query}`;
}

function TinodeWebApp({ location }) {
  const feedback = useFeedback();
  useEffect(() => {
    const message = takeSwitchError();
    if (message) feedback.notify({ tone: 'error', message });
  }, [feedback]);
  const { pathname = '/', search = '', hash = '' } = location;
  // Preview the new-task surface even when this browser restores an old conversation.
  // Keep the saved conversation intact so the regular workspace can resume it.
  const showOnboardingPreview = import.meta.env.DEV
    && ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)
    && new URLSearchParams(search).get('onboarding_preview') === '1';
  const entryMatch = pathname.match(/^\/e\/([^/]+)$/);
  const entrySceneKey = entryMatch ? decodeURIComponent(entryMatch[1]) : '';
  const channelDeviceLink = pathname === '/channel-device-link';
  const channelAccountLink = pathname === '/channel-account-link';
  const requestedOpen = new URLSearchParams(search).get('open') || '';
  const downloadLinkKey = requestedOpen === 'download' ? `${pathname}?${search}#${hash}` : '';
  const relayReportPath = relayReportPathFromLocation(pathname, search);
  const [user, setUser] = useState(() => getInitialUser());
  const [wikiMemoryViewer, setWikiMemoryViewer] = useState(null);
  const viewerUid = user?.uid;
  useEffect(() => {
    if (!viewerUid) {
      setWikiMemoryViewer(null);
      return;
    }
    const controller = new AbortController();
    api.getWikiMemoryAvailability({ signal: controller.signal }).then(({ enabled }) => {
      if (!controller.signal.aborted) setWikiMemoryViewer(enabled === true ? viewerUid : null);
    }).catch(() => {
      if (!controller.signal.aborted) setWikiMemoryViewer(null);
    });
    return () => controller.abort();
  }, [viewerUid]);
  useEffect(() => {
    if (!viewerUid || !search.includes('viewer_return=')) return;
    const destination = artifactViewerReturnURL(search);
    if (destination) window.location.replace(destination);
  }, [viewerUid, search]);

  const [sessionRestoreError, setSessionRestoreError] = useState('');
  const [sessionRestoreAttempt, setSessionRestoreAttempt] = useState(0);
  const restoreRevision = viewerUid ? null : getAuthRevision();
  const retrySessionRestore = useCallback(() => {
    setSessionRestoreAttempt((attempt) => attempt + 1);
  }, []);
  const [activeTab, setActiveTab] = useState(TABS.CHATS);
  const [theme, setTheme] = useState(() => (
    DEV_THEME_PREVIEW || normalizeTheme(readStorageValue(THEME_STORAGE_KEY))
  ));
  const tide = useTideScene(theme === 'tide');
  const isTide = theme === 'tide';
  const visuals = useJournal(isTide ? journalKey(user) : null);
  const gallerySkills = pathname === '/qingjian/skills' || pathname === '/qingjian/skills/';
  const [activeView, changeView] = useState(() => {
    if (gallerySkills) return 'skillhub';
    if (isTablePreview(location)) return 'table-preview';
    const params = new URLSearchParams(search);
    if (/^[a-z][a-z0-9_-]{0,47}$/.test(params.get('app_review') || '')) return 'apps';
    if (params.get('view') === 'apps') return 'apps';
    if (import.meta.env.DEV && import.meta.env.MODE === 'first-visit'
      && params.get('personal_home_preview') === '1') return 'personal-home';
    return pathname === '/' && !search ? restoredView(viewerUid) : 'chats';
  });
  // Login can return from /login?next=... without remounting the workspace.
  useEffect(() => {
    if (gallerySkills) changeView('skillhub');
  }, [gallerySkills]);
  // Keep history entries local to this tab. Never store message contents,
  // tokens or permissions. Explicit deep links own their navigation.
  const setActiveView = useCallback(view => {
    if (isTablePreview(window.location) || (gallerySkills && view !== 'skillhub')) {
      navigateBrowserPath('/', { replace: true });
    }
    if (view !== 'apps' && window.location.pathname === '/' && window.location.search) {
      const params = new URLSearchParams(window.location.search);
      const hadAppsDeepLink = params.get('view') === 'apps'
        || /^[a-z][a-z0-9_-]{0,47}$/.test(params.get('app_review') || '');
      if (hadAppsDeepLink) {
        if (params.get('view') === 'apps') params.delete('view');
        params.delete('app_review');
        const nextQuery = params.toString();
        const nextUrl = `/${nextQuery ? `?${nextQuery}` : ''}${window.location.hash}`;
        const nextState = viewerUid && getToken() && !nextQuery
          ? { ...window.history.state, ccView: { uid: viewerUid, view } }
          : window.history.state;
        try {
          window.history.pushState(nextState, '', nextUrl);
        } catch { /* history may be unavailable in embedded browsers */ }
        changeView(view);
        return;
      }
    }
    if (viewerUid && getToken() && window.location.pathname === '/' && !window.location.search) {
      const history = window.history;
      const here = history.state?.ccView;
      if ((here?.uid === viewerUid ? here.view : 'chats') !== view) {
        try {
          history.pushState({ ...history.state, ccView: { uid: viewerUid, view } }, '');
        } catch { /* history may be unavailable in embedded browsers */ }
      }
    }
    changeView(view);
  }, [viewerUid, gallerySkills]);
  useEffect(() => {
    const restore = () => {
      if (isTablePreview(window.location)) { changeView('table-preview'); return; }
      if (window.location.pathname === '/' && window.location.search) {
        const params = new URLSearchParams(window.location.search);
        if (params.get('view') === 'apps' || /^[a-z][a-z0-9_-]{0,47}$/.test(params.get('app_review') || '')) {
          changeView('apps');
          return;
        }
      }
      if (window.location.pathname === '/' && !window.location.search) changeView(restoredView(viewerUid));
    };
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, [viewerUid]);
  const libraryOpen = activeView === 'apps' || activeView === 'skillhub';
  const betaLibrarySurface = libraryOpen ? (activeView === 'apps' ? 'apps' : 'skills') : null;
  useBetaOpsPage(betaLibrarySurface, viewerUid);
  const [libraryTourStep, setLibraryTourStep] = useState(null);
  const [realSpace, setRealSpace] = useState(false);
  const tideSkills = (isTide || gallerySkills) && activeView === 'skillhub'
    && (!TideLab || realSpace || gallerySkills) && (!libraryTourStep || libraryTourStep === 'done');
  const appsTabGuideRef = useRef(null);
  useEffect(() => {
    if (!libraryOpen) setLibraryTourStep(null);
  }, [libraryOpen, viewerUid]);
  const [libraryHeaderControls, setLibraryHeaderControls] = useState(null);
  const libraryTabKey = viewerUid ? `catsco.library.tab.${viewerUid}` : '';
  const lastLibraryTabRef = useMemo(() => ({
    current: libraryTabKey && readStorageValue(libraryTabKey) === 'skillhub' ? 'skillhub' : 'apps',
  }), [libraryTabKey]);
  const appsViewStateRef = useMemo(() => ({ current: null }), [user?.uid]);
  const appReviewDrafts = useMemo(() => new Map(), [user?.uid]);
  useAppReviewUnload(appReviewDrafts);
  const skillHubViewStateRef = useMemo(() => ({ current: null }), [user?.uid]);
  const skillInstallQueues = useMemo(() => new Map(), [user?.uid]);
  const openLibraryTab = (tab, agent = null) => {
    lastLibraryTabRef.current = tab;
    if (libraryTabKey) writeStorageValue(libraryTabKey, tab);
    if (tab === 'skillhub') {
      if (!agent) skillHubViewStateRef.current = null;
      setSkillHubInitialAgent(agent);
    }
    setActiveView(tab);
    setMobileSidebarOpen(false);
  };
  const [skillHubUpdateSummary, setSkillHubUpdateSummary] = useState(() => createEmptySkillHubUpdateSummary());
  const skillHubUpdateRequestRef = useRef(0);
  const skillHubCatalogueByIDRef = useRef(new Map());
  const [skillHubInitialAgent, setSkillHubInitialAgent] = useState(null);
  const skillHubNavigateRef = useRef(null);
  const returnFromLibrary = () => {
    const back = () => setActiveView('chats');
    if (activeView === 'skillhub' && skillHubNavigateRef.current) skillHubNavigateRef.current(back);
    else back();
  };
  const registerSkillHubNavigation = useCallback((navigate) => {
    skillHubNavigateRef.current = navigate;
    return () => { if (skillHubNavigateRef.current === navigate) skillHubNavigateRef.current = null; };
  }, []);
  const [activeTopic, _setActiveTopic] = useState(() => (
    user?.uid ? readStoredTopic(user.uid) : null
  ));
  const [taskDraft, setTaskDraft] = useState(null);
  const [emptyTaskSelectedAgent, setEmptyTaskSelectedAgent] = useState(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const shortcutsRef = useRef(null);
  const journey = useTaskJourney(user?.uid, activeTopic?.isGroup || activeTopic?.isBot
    || activeTopic?.topicId?.startsWith('grp_') ? activeTopic.topicId : null, shortcutsRef, feedback);
  const [quickLaunch, setQuickLaunch] = useState(null);
  const openRecentApp = item => {
    setQuickLaunch({ uid: String(user.uid), item });
    openLibraryTab('apps');
  };
  useEffect(() => {
    if (activeView !== 'apps' || quickLaunch?.uid !== String(user?.uid)) setQuickLaunch(null);
  }, [activeView, user?.uid, quickLaunch]);
  const [messageLocationRequest, setMessageLocationRequest] = useState(null);
  const messageLocationSequenceRef = useRef(0);
  const taskDraftSequenceRef = useRef(0);
  const draftTaskContextRef = useRef(null);
  const draftTaskCoordinatorRef = useRef(null);
  const pendingDraftTransferRef = useRef(null);
  const standaloneRequestRef = useRef(null);
  if (!draftTaskCoordinatorRef.current) {
    draftTaskCoordinatorRef.current = createDraftTaskCoordinator(() => {
      const { identity, agentId } = draftTaskContextRef.current;
      return `${getAuthRevision()}|${getToken()}|${identity}|${agentId}`;
    });
  }
  const composerDraftStoreRef = useRef(null);
  const composerDraftOwnerRef = useRef('');
  const composerDraftOwner = String(user?.uid || '');

  const registerSkillHubCatalogue = useCallback((catalogueByID) => {
    if (!(catalogueByID instanceof Map)) return;
    const fetchedAt = Date.now();
    // Keep entries learned from a previous catalogue search. Search results
    // replace the child view's list, but an installed Skill outside that
    // search still needs its verified detail for the update filter.
    const merged = new Map();
    for (const [skillID, entry] of skillHubCatalogueByIDRef.current) {
      if (Date.now() - Number(entry?.fetchedAt || 0) <= SKILLHUB_UPDATE_REFRESH_INTERVAL_MS * 2) {
        merged.set(skillID, entry);
      }
    }
    for (const [skillID, skill] of catalogueByID) {
      merged.delete(skillID);
      merged.set(skillID, { skill, fetchedAt });
    }
    while (merged.size > 200) {
      merged.delete(merged.keys().next().value);
    }
    skillHubCatalogueByIDRef.current = merged;
  }, []);

  const refreshSkillHubUpdateSummary = useCallback(async (options = {}) => {
    const requestID = skillHubUpdateRequestRef.current + 1;
    skillHubUpdateRequestRef.current = requestID;
    if (!user?.uid || typeof api.getMyBots !== 'function') {
      setSkillHubUpdateSummary(createEmptySkillHubUpdateSummary());
      return null;
    }
    try {
      const response = await api.getMyBots();
      const summary = await collectSkillHubUpdateSummary({
        bots: response?.bots || response?.agents || response || [],
        userUid: user.uid,
        getDefinition: api.getBotDefinitionSkills,
        getSkill: api.getSkillHubSkill,
        catalogueByID: options.catalogueByID instanceof Map
          ? options.catalogueByID
          : skillHubCatalogueByIDRef.current,
      });
      if (requestID !== skillHubUpdateRequestRef.current) return null;
      setSkillHubUpdateSummary(summary);
      return summary;
    } catch {
      // Keep the last known count during a transient refresh failure. A failed
      // background check must not turn a visible update notification into a
      // false "no updates" state.
      return null;
    }
  }, [user?.uid]);

  useEffect(() => {
    if (!user?.uid) {
      setSkillHubUpdateSummary(createEmptySkillHubUpdateSummary());
      skillHubCatalogueByIDRef.current = new Map();
      return undefined;
    }
    refreshSkillHubUpdateSummary().catch(() => {});
    // A tab switch fires `focus` and `visibilitychange` together, and this
    // refresh fans out to the catalogue and to every installed skill. Run one
    // round per burst and let the signals that travel with it join it.
    const resume = createSingleFlightRunner(() => {
      if (document.visibilityState !== 'visible') return undefined;
      return refreshSkillHubUpdateSummary();
    });
    const refreshWhenVisible = () => { resume.schedule(); };
    const timer = window.setInterval(refreshWhenVisible, SKILLHUB_UPDATE_REFRESH_INTERVAL_MS);
    window.addEventListener('focus', refreshWhenVisible);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      resume.cancel();
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshWhenVisible);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [refreshSkillHubUpdateSummary, user?.uid]);

  if (composerDraftStoreRef.current === null
    || (composerDraftOwner && composerDraftOwner !== composerDraftOwnerRef.current)) {
    composerDraftStoreRef.current?.deactivate?.();
    composerDraftOwnerRef.current = composerDraftOwner;
    composerDraftStoreRef.current = createComposerDraftStore(composerDraftOwner);
  }
  const persistedTaskContext = readComposerTaskContextDraft(
    composerDraftStoreRef.current,
    NEW_TASK_DRAFT_KEY,
  );
  const hasPersistedTaskPayload = hasNewTaskDraftPayload(composerDraftStoreRef.current);
  const draftStore = composerDraftStoreRef.current;
  const composerQueueStore = useMemo(() => createComposerQueueStore(user?.uid), [draftStore, user?.uid]);
  const unsentTopics = useSyncExternalStore(composerQueueStore.subscribe, composerQueueStore.unsentTopics);
  const previousQueue = useRef(null);
  useEffect(() => {
    const uid = String(user?.uid || '');
    // Only a change of account should discard this tab's pending messages.
    // Effect cleanup also runs on StrictMode remounts and page transitions.
    if (previousQueue.current?.uid && previousQueue.current.uid !== uid) {
      previousQueue.current.store.clear();
    }
    previousQueue.current = { uid, store: composerQueueStore };
  }, [composerQueueStore, user?.uid]);
  const draftDeviceId = useSyncExternalStore(draftStore.subscribe,
    () => readComposerTaskContextDraft(draftStore, NEW_TASK_DRAFT_KEY)?.deviceId || '');

  useEffect(() => {
    composerDraftStoreRef.current?.activate?.();
    return () => {
      composerDraftStoreRef.current?.deactivate?.();
    };
  }, []);

  useEffect(() => {
    if (!user) return undefined;
    const handleGlobalSearchShortcut = (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== 'k') return;
      const blocked = shortcutBlocked(event);
      event.preventDefault();
      if (blocked) return;
      setSearchOpen(true);
    };
    document.addEventListener('keydown', handleGlobalSearchShortcut);
    return () => document.removeEventListener('keydown', handleGlobalSearchShortcut);
  }, [user]);

  const setActiveTopic = useCallback((nextValue) => {
    _setActiveTopic((prev) => {
      const next = typeof nextValue === 'function' ? nextValue(prev) : nextValue;
      const normalized = normalizeActiveTopic(next);
      writeStoredTopic(user?.uid, normalized);
      return normalized;
    });
  }, [user?.uid]);
  const [onlineUsers, setOnlineUsers] = useState({});
  const [wsStatus, setWsStatus] = useState(user ? 'connecting' : 'disconnected');
  const [profileStart, startProfile] = useState('appearance');
  const [lastCount, setLastCount] = useState(null);
  const completedTasks = lastCount && lastCount.uid === viewerUid ? lastCount.tasks : null;
  const reportCompleted = useCallback((tasks, running = []) => {
    setLastCount(old => old && old.uid === viewerUid && old.tasks.length === tasks.length &&
      old.running.length === running.length && running.every((expiry, i) => Object.is(expiry, old.running[i])) &&
      tasks.every(({ id, name, at }, i) => id === old.tasks[i].id && name === old.tasks[i].name &&
        Object.is(at, old.tasks[i].at)) ? old : { uid: viewerUid, tasks, running });
  }, [viewerUid]);
  const [entry, setEntry] = useState(null);
  const openPrefs = pane => { startProfile(pane); setShowProfileEditor(true); };
  const openHome = (view='tide-profile') => {
    setMobileSidebarOpen(false);
    setActiveView(view);
  };
  useEffect(() => {
    if (!isTide && ['tide-profile','tide-studio'].includes(activeView)) setActiveView('chats');
    if (activeView !== 'apps') setEntry(null);
    if (!isTide || !['apps','skillhub'].includes(activeView)) setRealSpace(false);
  }, [activeView, isTide]);
  const [showProfileEditor, setShowProfileEditor] = useState(false);
  const [showProfilePopover, setShowProfilePopover] = useState(false);
  const [showAccountSwitcher, setShowAccountSwitcher] = useState(false);
  const referrals = useMemo(() => createReferralDialogState(), [user?.uid]);
  const profilePopoverRef = useRef(null);
  const profileTriggerRef = useRef(null);
  const referralsTriggerRef = useRef(null);
  const [showFeedbackModal, setShowFeedbackModal] = useState(false);
  const [showDesktopConnectModal, setShowDesktopConnectModal] = useState(false);
  const [handledDownloadLinkKey, setHandledDownloadLinkKey] = useState('');
  const downloadLinkPending = Boolean(downloadLinkKey && handledDownloadLinkKey !== downloadLinkKey);
  const [showWorkspaceOnboardingReplay, setShowWorkspaceOnboardingReplay] = useState(false);
  const [workspaceOnboardingDismissedInSession, setWorkspaceOnboardingDismissedInSession] = useState(false);
  const [desktopModalMode, setDesktopModalMode] = useState('connect');
  const [showRelayModal, setShowRelayModal] = useState(false);
  const [openRelayPlanChooser, setOpenRelayPlanChooser] = useState(false);
  const [relayLinkHandled, setRelayLinkHandled] = useState(false);
  const [showYearReviewModal, setShowYearReviewModal] = useState(false);
  const [yearReviewLinkHandled, setYearReviewLinkHandled] = useState(false);
  const yearReviewEntry = resolveYearReviewEntry({
    isTide,
    requestedOpen,
    yearReviewLinkHandled,
  });
  const relayAdminRevision = viewerUid && getToken() ? getAuthRevision() : null;
  const [relayAdminAccess, setRelayAdminAccess] = useState(null);
  const relayAdminAllowed = relayAdminRevision !== null
    && relayAdminAccess?.uid === viewerUid && relayAdminAccess?.revision === relayAdminRevision;
  const [relayAdminPath, setRelayAdminPath] = useState(null);
  const handledRelayReportPath = useRef(null);
  const [serviceAgentsAllowed, setServiceAgentsAllowed] = useState(false);
  const [serviceAgentsOpen, setServiceAgentsOpen] = useState(false);
  const recoveredProfileRef = useRef(null);
  const showAutomaticWorkspaceOnboarding = activeView === 'chats'
    && !isTide
    && !downloadLinkPending
    && !showDesktopConnectModal
    && !showRelayModal
    && !(yearReviewEntry.enabled && showYearReviewModal)
    && !showWorkspaceOnboardingReplay
    && !workspaceOnboardingDismissedInSession
    && (showOnboardingPreview || (shouldShowWorkspaceOnboarding(user)
      && !shouldDeferWorkspaceOnboarding({
        channelDeviceLink,
        channelAccountLink,
        relayLinkPending: requestedOpen === 'relay' && !relayLinkHandled,
        yearReviewLinkPending: yearReviewEntry.deferOnboarding,
      })));

  const [guidedDeviceVisit, setGuidedDeviceVisit] = useState(false);
  const dismissAutomaticWorkspaceOnboarding = () => {
    const key = firstVisitTourStorageKey(user.uid);
    if (!readStorageValue(key)) {
      writeStorageValue(key, 'welcome');
      window.dispatchEvent(new Event('cc:first-visit-tour-requested'));
    }
    setWorkspaceOnboardingDismissedInSession(true);
  };
  const openDesktopModal = useCallback((mode = 'connect', guided = false) => {
    setGuidedDeviceVisit(guided);
    setDesktopModalMode(mode === 'download' ? 'download' : mode === 'computers' ? 'computers' : 'connect');
    setShowDesktopConnectModal(true);
  }, []);

  const closeDesktopConnectModal = useCallback(() => {
    setShowDesktopConnectModal(false);
    if (downloadLinkKey) setHandledDownloadLinkKey(downloadLinkKey);
  }, [downloadLinkKey]);

  const openWorkspaceOnboardingReplay = useCallback(() => {
    // A manual replay owns the onboarding slot for the rest of this session.
    // This prevents a preview/automatic card from resurfacing after it is closed.
    setWorkspaceOnboardingDismissedInSession(true);
    setShowProfilePopover(false);
    setShowProfileEditor(false);
    closeDesktopConnectModal();
    setShowWorkspaceOnboardingReplay(true);
  }, [closeDesktopConnectModal]);

  const closeRelayModal = useCallback(() => {
    setShowRelayModal(false);
    setOpenRelayPlanChooser(false);
    setRelayLinkHandled(true);
    if (requestedOpen === 'relay') {
      const params = new URLSearchParams(search);
      params.delete('open');
      params.delete('plan');
      if (params.get('source') === 'pricing') params.delete('source');
      const query = params.toString();
      navigateBrowserPath(pathname + (query ? '?' + query : '') + hash, { replace: true });
    }
    if (user?.uid && readStorageValue(firstVisitTourStorageKey(user.uid)) === 'welcome') {
      window.dispatchEvent(new Event('cc:data-changed'));
    }
  }, [user?.uid, requestedOpen, search, pathname, hash]);

  const closeYearReviewModal = useCallback(() => {
    setShowYearReviewModal(false);
    setYearReviewLinkHandled(true);
    if (requestedOpen === 'year-review') {
      const params = new URLSearchParams(search);
      params.delete('open');
      const query = params.toString();
      navigateBrowserPath(pathname + (query ? '?' + query : '') + hash, { replace: true });
    }
  }, [requestedOpen, search, pathname, hash]);

  useEffect(() => {
    setRelayLinkHandled(false);
    setYearReviewLinkHandled(false);
    if (requestedOpen === 'relay') setShowRelayModal(true);
    if (yearReviewEntry.enabled && requestedOpen === 'year-review') {
      setShowYearReviewModal(true);
    } else if (yearReviewEntry.shouldStripStaleDeepLink) {
      setShowYearReviewModal(false);
      const params = new URLSearchParams(search);
      params.delete('open');
      const query = params.toString();
      navigateBrowserPath(pathname + (query ? '?' + query : '') + hash, { replace: true });
    }
    if (requestedOpen === 'download' && downloadLinkPending) openDesktopModal('download');
  }, [
    downloadLinkPending,
    hash,
    openDesktopModal,
    pathname,
    requestedOpen,
    search,
    yearReviewEntry.enabled,
    yearReviewEntry.shouldStripStaleDeepLink,
  ]);

  useEffect(() => {
    // A token without its cached profile is being recovered below. Keep
    // the original deep link stable until the server accepts or rejects it.
    if (!user && getToken()) return;
    const redirectPath = authenticationRedirectPath({
      authenticated: Boolean(user),
      location: { pathname, search, hash },
    });
    if (redirectPath) navigateBrowserPath(redirectPath, { replace: true });
  }, [hash, pathname, search, user]);

  useEffect(() => {
    if (relayAdminRevision === null) return undefined;
    const token = getToken();
    let cancelled = false;
    // The access response issues the scoped cookie the iframe needs.
    api.getRelayAdminAccess()
      .then((res) => {
        if (!cancelled && isCurrentAuthSession(token, relayAdminRevision)) {
          setRelayAdminAccess(res?.allowed === true ? { uid: viewerUid, revision: relayAdminRevision } : null);
        }
      })
      .catch(() => { /* non-whitelisted users just see no button */ });
    return () => { cancelled = true; };
  }, [relayAdminRevision, viewerUid]);

  useEffect(() => {
    if (!relayAdminAllowed || !relayReportPath) {
      handledRelayReportPath.current = null;
      return;
    }
    if (handledRelayReportPath.current === relayReportPath) return;
    handledRelayReportPath.current = relayReportPath;
    setRelayAdminPath(relayReportPath);
  }, [relayAdminAllowed, relayReportPath]);

  // Agent 工具内测门（2026-10-16）：仅白名单 uid 可见入口（服务端静默判定）。
  useEffect(() => {
    let cancelled = false;
    if (!user) return undefined;
    api.getServiceAgentsCatalogAccess()
      .then((res) => { if (!cancelled) setServiceAgentsAllowed(Boolean(res?.allowed)); })
      .catch(() => { /* non-whitelisted users just see no button */ });
    return () => { cancelled = true; };
  }, [user?.uid]);
  const [cloudArtifactsRequest, setCloudArtifactsRequest] = useState(null);
  const [standaloneCloudArtifactsRequest, setStandaloneCloudArtifactsRequest] = useState(null);
  const [standaloneCloudArtifactsTab, setStandaloneCloudArtifactsTab] = useState('active');
  const [standaloneCloudArtifactsExpanded, setStandaloneCloudArtifactsExpanded] = useState(false);
  const cloudArtifactsRequestSequenceRef = useRef(0);
  const consumeCloudArtifactsRequest = useCallback((requestId) => {
    if (!requestId) return;
    setCloudArtifactsRequest((current) => (
      current?.requestId === requestId ? null : current
    ));
  }, []);
  const [managedGroup, setManagedGroup] = useState(null);
  const appShellRef = useRef(null);
  const mobileGestureRef = useRef(null);
  const [savedSidebarCollapsed, setAppSidebarCollapsed] = useState(() => loadAppSidebarCollapsed());
  const [appSidebarPreferredWidth, setAppSidebarPreferredWidth] = useState(() => loadSidebarWidth());
  const [sidebarViewportWidth, setSidebarViewportWidth] = useState(() => window.innerWidth);
  const [sidebarMotion, setSidebarMotion] = useState(null);
  const [isSidebarResizing, setIsSidebarResizing] = useState(false);
  const [manuallyOpenedSidebar, setMobileSidebarOpen] = useState(false);
  const [libraryGuideTarget, setLibraryGuideTarget] = useState(null);
  const [personalHomeGuideTarget, setPersonalHomeGuideTarget] = useState(null);
  const [deviceGuideTarget, setDeviceGuideTarget] = useState(null);
  const [guideEntry, setGuideEntry] = useState(null);
  const [guidedPersonalHome, setGuidedPersonalHome] = useState(false);
  const openPersonalHome = () => {
    setGuidedPersonalHome(guideEntry === 'personal-home');
    setShowProfilePopover(false);
    setShowProfileEditor(false);
    setMobileSidebarOpen(false);
    setActiveView('personal-home');
  };
  // The mobile drawer never reserves a desktop rail or overwrites its preference.
  const isMobileSidebar = sidebarViewportWidth <= 768;
  const revealGuideDrawer = guideEntry === 'library' || guideEntry === 'personal-home';
  const mobileSidebarOpen = isMobileSidebar && (manuallyOpenedSidebar || revealGuideDrawer);
  const appSidebarCollapsed = !isMobileSidebar && savedSidebarCollapsed;
  const [newTaskRequest, setNewTaskRequest] = useState(0);
  const [liquidThemeAccess, setLiquidThemeAccess] = useState(() => ({
    loading: false,
    unlocked: isLiquidTheme(DEV_THEME_PREVIEW) || isLiquidThemeUnlocked(),
  }));
  const [currentModelName, setCurrentModelName] = useState(DEFAULT_MODEL_NAME);
  const [relayUsageSummary, setRelayUsageSummary] = useState(null);
  const [activeAgentModel, setActiveAgentModel] = useState(null);
  const [activeAgentState, setActiveAgentState] = useState(null);
  const [loadedDeviceGroup, setLoadedDeviceGroup] = useState(null);
  const handleDeviceGroupLoaded = useCallback((topicId, group, members) => {
    const memberCount = Number(group.member_count || members.length);
    const soloTask = (group.kind === 'agent_task' || group.is_agent_task === true) && memberCount === 2;
    const bot = soloTask && members.find(member => member.is_bot || member.account_type === 'bot');
    setLoadedDeviceGroup({
      topicId, userId: user?.uid, soloTask,
      agent: bot ? { uid: bot.user_id, display_name: bot.display_name || bot.username } : null,
    });
  }, [user?.uid]);
  const activeTopicId = activeTopic?.topicId || '';
  const visibleTopicId = activeView === 'chats' && !showOnboardingPreview ? activeTopicId : '';
  const restoredTaskAgent = hasPersistedTaskPayload || draftDeviceId ? persistedTaskContext?.agent : null;
  const draftAgent = taskDraft ? taskDraft.agent : emptyTaskSelectedAgent || restoredTaskAgent;
  const replayFeatureGuide = () => {
    const key = firstVisitTourStorageKey(user.uid);
    const saved = readStorageValue(key);
    const step = saved?.startsWith('paused:') ? saved.slice(7) : 'welcome';
    writeStorageValue(key, 'manual:' + step);
    setShowProfilePopover(false);
    setShowProfileEditor(false);
    setMobileSidebarOpen(false);
    setWorkspaceOnboardingDismissedInSession(true);
    setStandaloneCloudArtifactsRequest(null);
    setActiveTopic(null);
    setActiveView('chats');
    window.dispatchEvent(new Event('cc:first-visit-tour-requested'));
  };
  const draftAgentUID = Number(draftAgent?.uid || draftAgent?.id || 0);
  const modelContextId = activeTopicId || (draftAgentUID > 0 ? `draft:${taskDraft?.key || draftAgentUID}` : '');
  const modelContext = activeTopic || (modelContextId ? { topicId: modelContextId, isGroup: false } : null);
  const modelContextIdRef = useRef(modelContextId);
  modelContextIdRef.current = modelContextId;
  const handleActiveAgentModelChange = useCallback((modelState) => {
    const topicId = activeTopicId;
    setActiveAgentModel((current) => applyScopedModelUpdate(current, {
      activeTopicId: modelContextIdRef.current,
      topicId,
      modelState,
    }));
  }, [activeTopicId]);
  const displayedAgentModel = resolveScopedModelState(modelContext, activeAgentModel);
  const handleActiveAgentChange = useCallback((agent) => {
    const topicId = activeTopicId;
    setActiveAgentState((current) => {
      if (!topicId || topicId !== modelContextIdRef.current) return current;
      return { topicId, agent };
    });
  }, [activeTopicId]);
  const displayedActiveAgent = resolveDisplayedActiveAgent(
    activeTopicId,
    activeAgentState,
    taskDraft,
    emptyTaskSelectedAgent,
    restoredTaskAgent,
  );
  const mobileModelInfo = buildMobileModelInfo(
    currentModelName,
    displayedAgentModel,
    relayUsageSummary,
  );
  const deviceGroup = loadedDeviceGroup?.topicId === activeTopicId && loadedDeviceGroup?.userId === user?.uid
    ? loadedDeviceGroup : null;
  const groupDeviceSharing = Boolean(activeTopic?.isGroup && (deviceGroup
    ? !deviceGroup.soloTask
    : activeTopic.isAgentTask === false || activeTopic.memberCount > 2));
  const deviceAgent = deviceGroup?.agent || displayedActiveAgent;
  const showCloudArtifactsAction = canOpenCloudArtifacts(activeTopic, displayedActiveAgent);
  const openCloudArtifactsForAgent = useCallback((agentUid, selection = {}) => {
    const normalizedAgentUid = Number(agentUid || 0);
    if (normalizedAgentUid <= 0 && !activeTopicId) return;
    cloudArtifactsRequestSequenceRef.current += 1;
    const request = {
      agentUid: normalizedAgentUid,
      requestId: cloudArtifactsRequestSequenceRef.current,
      topicId: activeTopicId,
      initialTab: selection.initialTab || (activeTopicId ? 'files' : 'gateway'),
      file: selection.file,
      app: selection.app,
    };
    if (activeTopicId) {
      setStandaloneCloudArtifactsRequest(null);
      setCloudArtifactsRequest(request);
      return;
    }
    setCloudArtifactsRequest(null);
    setStandaloneCloudArtifactsTab(request.initialTab);
    setStandaloneCloudArtifactsExpanded(false);
    setStandaloneCloudArtifactsRequest(request);
  }, [activeTopicId]);

  const handleOpenCloudArtifacts = useCallback((selection) => {
    openCloudArtifactsForAgent(displayedActiveAgent?.uid || displayedActiveAgent?.id, selection);
  }, [displayedActiveAgent?.id, displayedActiveAgent?.uid, openCloudArtifactsForAgent]);

  const restoreStandaloneCloudArtifacts = useCallback(() => {
    setStandaloneCloudArtifactsExpanded(false);
    window.requestAnimationFrame?.(() => {
      document.querySelector('.v3-file-preview-shell .cc-workspace-fullscreen-action')?.focus({ preventScroll: true });
    });
  }, []);

  const toggleStandaloneCloudArtifacts = useCallback(() => {
    if (standaloneCloudArtifactsExpanded) {
      restoreStandaloneCloudArtifacts();
    } else if (window.innerWidth > 1024) {
      setStandaloneCloudArtifactsExpanded(true);
    }
  }, [restoreStandaloneCloudArtifacts, standaloneCloudArtifactsExpanded]);

  useEffect(() => {
    const restoreOnSmallViewport = () => {
      if (window.innerWidth <= 1024) setStandaloneCloudArtifactsExpanded(false);
    };
    const restoreOnEscape = (event) => {
      if (!standaloneCloudArtifactsRequest || !standaloneCloudArtifactsExpanded
        || event.key !== 'Escape' || event.defaultPrevented
        || document.querySelector('.cc-app-focus .cloud-artifacts-overflow[open]')) return;
      event.preventDefault();
      restoreStandaloneCloudArtifacts();
    };
    window.addEventListener('resize', restoreOnSmallViewport);
    window.addEventListener('keydown', restoreOnEscape);
    return () => {
      window.removeEventListener('resize', restoreOnSmallViewport);
      window.removeEventListener('keydown', restoreOnEscape);
    };
  }, [restoreStandaloneCloudArtifacts, standaloneCloudArtifactsExpanded, standaloneCloudArtifactsRequest]);

  const handleOpenManagedAgentArtifacts = useCallback((agentUid) => {
    setActiveView('chats');
    setMobileSidebarOpen(false);
    openCloudArtifactsForAgent(agentUid, { initialTab: 'active' });
  }, [openCloudArtifactsForAgent]);

  useEffect(() => {
    if (!activeTopicId) return;
    setStandaloneCloudArtifactsRequest(null);
    setEmptyTaskSelectedAgent(null);
  }, [activeTopicId]);
  const appSidebarMaxWidth = getSidebarMaxWidth(sidebarViewportWidth);
  const mobileProfileSettingsDirect = shouldOpenProfileSettingsDirectly(sidebarViewportWidth);
  const appSidebarWidth = clampSidebarWidth(
    appSidebarPreferredWidth,
    MIN_APP_SIDEBAR_WIDTH,
    appSidebarMaxWidth,
  );
  const previewAppSidebarWidth = useCallback((nextWidth) => {
    appShellRef.current?.style.setProperty('--cc-sidebar-user-width', `${nextWidth}px`);
  }, []);
  const commitAppSidebarWidth = useCallback((nextWidth) => {
    setAppSidebarPreferredWidth(nextWidth);
    saveSidebarWidth(nextWidth);
  }, []);

  // Mobile navigation uses a discrete swipe: the panel opens or closes after
  // the gesture crosses the threshold, without exposing drag progress.
  const onMobileTouchStart = useCallback((event) => {
    if (window.innerWidth > 768 || event.touches.length !== 1) return;
    const touch = event.touches[0];
    const target = event.target;
    if (target?.closest?.('.tide-sky .celestial')) return;
    const sidebarWidth = getMobileSidebarWidth(window.innerWidth);
    if (!mobileSidebarOpen) {
      const fromMain = target?.closest?.('.v3-main');
      const fromEdge = touch.clientX <= 28;
      if (!fromMain || target.closest('button, input, textarea, a, [contenteditable="true"]')) {
        if (!fromEdge) return;
      }
      mobileGestureRef.current = { startX: touch.clientX, startY: touch.clientY, mode: 'open' };
      return;
    }
    if (touch.clientX > sidebarWidth && !target?.closest?.('.v3-sidebar')) return;
    mobileGestureRef.current = { startX: touch.clientX, startY: touch.clientY, mode: 'close' };
  }, [mobileSidebarOpen]);

  const onMobileTouchMove = useCallback((event) => {
    const gesture = mobileGestureRef.current;
    if (!gesture || event.touches.length !== 1) return;
    const touch = event.touches[0];
    const dx = touch.clientX - gesture.startX;
    const dy = touch.clientY - gesture.startY;
    if (Math.abs(dy) > Math.abs(dx) * 1.15) {
      mobileGestureRef.current = null;
      return;
    }
    if (Math.abs(dx) > 8) event.preventDefault();
  }, []);

  const onMobileTouchEnd = useCallback((event) => {
    const gesture = mobileGestureRef.current;
    mobileGestureRef.current = null;
    if (!gesture) return;
    const touch = event.changedTouches[0];
    const dx = touch.clientX - gesture.startX;
    if (Math.abs(dx) < 56) return;
    if (gesture.mode === 'open' && dx > 0) {
      setSidebarMotion('mobile');
      setMobileSidebarOpen(true);
    } else if (gesture.mode === 'close' && dx < 0) {
      setSidebarMotion('mobile');
      setMobileSidebarOpen(false);
    }
  }, []);

  useEffect(() => {
    setNotificationPosition('--cc-toast-sidebar-width', `${appSidebarCollapsed ? 64 : appSidebarWidth}px`);
    return () => setNotificationPosition('--cc-toast-sidebar-width', '');
  }, [appSidebarCollapsed, appSidebarWidth]);

  useEffect(() => {
    applyDocumentTheme(theme);
    writeStorageValue(THEME_STORAGE_KEY, theme);
  }, [theme]);

  useEffect(() => {
    if (DEV_THEME_PREVIEW) {
      setLiquidThemeAccess({ loading: false, unlocked: isLiquidTheme(DEV_THEME_PREVIEW) });
      setTheme(DEV_THEME_PREVIEW);
      return;
    }

    const unlocked = isLiquidThemeUnlocked();
    setLiquidThemeAccess({ loading: false, unlocked });
    if (!unlocked) setTheme((current) => isLiquidTheme(current) ? 'light' : current);
  }, []);

  const selectTheme = useCallback((nextTheme) => {
    const normalized = normalizeTheme(nextTheme);
    if (isLiquidTheme(normalized) && !liquidThemeAccess.unlocked) return false;
    setTheme(normalized);
    return true;
  }, [liquidThemeAccess.unlocked]);

  const unlockLiquidTheme = useCallback(async (password, requestedTheme = 'liquid') => {
    const unlocked = await verifyLiquidThemePassword(password);
    if (!unlocked) throw new Error('密码不正确。');
    if (!saveLiquidThemeUnlock()) {
      throw new Error('浏览器未能保存解锁状态，请检查站点存储设置。');
    }
    setLiquidThemeAccess({ loading: false, unlocked: true });
    const normalized = normalizeTheme(requestedTheme);
    setTheme(isLiquidTheme(normalized) ? normalized : 'liquid');
    return { ok: true };
  }, []);

  useEffect(() => {
    const handleViewportResize = () => {
      setSidebarViewportWidth(window.innerWidth);
      // A layout change isn't a toggle. Do not slide the drawer across the
      // screen when rotating a device or switching to a narrow window.
      if ((window.innerWidth <= 768) !== isMobileSidebar) {
        setSidebarMotion(null);
        setMobileSidebarOpen(false);
      }
    };
    window.addEventListener('resize', handleViewportResize);
    return () => window.removeEventListener('resize', handleViewportResize);
  }, [isMobileSidebar]);

  useEffect(() => {
    if (!user?.uid) return undefined;
    let cancelled = false;
    const refresh = async () => {
      // Focus and cross-tab data changes also arrive while the tab is hidden.
      // Nothing on screen consumes the answer then, and the visibility handler
      // refreshes once on return, so skip the pair of requests here.
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const [usageResult, configResult] = await Promise.allSettled([api.getRelayUsage(), api.getRelayConfig()]);
      if (cancelled) return;
      const usage = usageResult.status === 'fulfilled' ? usageResult.value?.summary : null;
      const config = configResult.status === 'fulfilled' ? configResult.value : null;
      setRelayUsageSummary(usage);
      setCurrentModelName(resolveCurrentModelName(usage, config?.default_model || DEFAULT_MODEL_NAME));
    };
    const resume = createSingleFlightRunner(refresh);
    const scheduleRefresh = () => { resume.schedule(); };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') scheduleRefresh();
    };

    // `focus`, `visibilitychange` and `cc:data-changed` land together on a tab
    // switch. Run one round of both requests and let the others join it.
    resume.schedule();
    window.addEventListener('focus', scheduleRefresh);
    window.addEventListener('cc:data-changed', scheduleRefresh);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      cancelled = true;
      resume.cancel();
      window.removeEventListener('focus', scheduleRefresh);
      window.removeEventListener('cc:data-changed', scheduleRefresh);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [user?.uid]);

  useEffect(() => {
    if (activeTopicId || draftAgentUID <= 0 || !modelContextId) return undefined;
    let cancelled = false;
    const updateDraftModel = (modelState) => {
      setActiveAgentModel((current) => applyScopedModelUpdate(current, {
        activeTopicId: modelContextIdRef.current,
        topicId: modelContextId,
        modelState,
      }));
    };

    updateDraftModel({ isBot: true, state: 'loading', summary: null });
    api.getAgentQuota(draftAgentUID)
      .then((response) => {
        if (cancelled) return;
        const summary = response?.summary || null;
        updateDraftModel({
          isBot: true,
          state: summary ? 'ready' : 'unavailable',
          summary,
        });
      })
      .catch(() => {
        if (!cancelled) {
          updateDraftModel({ isBot: true, state: 'unavailable', summary: null });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeTopicId, draftAgentUID, modelContextId]);

  useEffect(() => {
    if (!showProfilePopover) return undefined;

    const handlePointerDown = (event) => {
      const target = event.target;
      if (profilePopoverRef.current?.contains(target)) return;
      if (target?.closest?.('.v3-profile-footer')) return;
      setShowProfilePopover(false);
    };
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') setShowProfilePopover(false);
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [showProfilePopover]);



  const persistUser = useCallback((nextUser) => {
    const profile = normalizeUserProfile(nextUser);
    if (!profile) return;

    // Storage is only a cache. A valid server profile must still unblock this
    // in-memory session when localStorage is full or unavailable.
    writeStoredUserProfile(profile);
    setUser(profile);
  }, []);

  useEffect(() => {
    if (!DEV_PREVIEW_ENABLED) return undefined;
    let cancelled = false;

    const activatePreviewAccount = async () => {
      try {
        const session = await api.login({
          account: DEV_PREVIEW_ACCOUNT,
          password: DEV_PREVIEW_PASSWORD,
        });
        if (cancelled) return;
        const previewUser = commitPreviewSession(session);
        if (!previewUser) {
          throw new Error('Failed to persist the local preview user profile');
        }
        setUser(previewUser);
        const previewSessionRevision = getAuthRevision();
        const profile = normalizeUserProfile(await api.getMe().catch(() => null));
        if (cancelled || !isCurrentAuthSession(session.token, previewSessionRevision)) return;
        if (profile) persistUser(profile);
      } catch (error) {
        console.warn('Failed to activate local preview account:', error);
      }
    };

    activatePreviewAccount();
    return () => {
      cancelled = true;
    };
  }, [persistUser]);

  const toggleAppSidebar = useCallback(() => {
    if (window.matchMedia('(max-width: 768px)').matches) {
      setSidebarMotion('mobile');
      setMobileSidebarOpen((open) => !open);
      setShowProfilePopover(false);
      return;
    }
    setSidebarMotion('desktop');
    setAppSidebarCollapsed((prev) => {
      const next = !prev;
      saveAppSidebarCollapsed(next);
      if (next) setShowProfilePopover(false);
      return next;
    });
  }, []);

  useEffect(() => {
    const handleSidebarShortcut = (event) => {
      if (!event.ctrlKey || event.altKey || event.metaKey || event.key.toLowerCase() !== 'b') return;
      if (shortcutBlocked(event)) return;
      event.preventDefault();
      toggleAppSidebar();
    };
    document.addEventListener('keydown', handleSidebarShortcut);
    return () => document.removeEventListener('keydown', handleSidebarShortcut);
  }, [toggleAppSidebar]);

  useEffect(() => {
    if (!mobileSidebarOpen) return undefined;

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') setMobileSidebarOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [mobileSidebarOpen]);

  const releaseSessionPush = useCallback((authToken, sessionRevision, signal) => {
    const registrationIDs = getPushCleanupRegistrationIDs();
    const registrationID = registrationIDs[0] || '';
    return enqueuePushOperation(() => !signal?.aborted && cleanupPushForSession({
      coordinator: pushTabCoordinator,
      registrationID,
      registrationIDs,
      getCurrentToken: getToken,
      sessionRevision,
      getCurrentSessionRevision: getAuthRevision,
      unsubscribeOnServer: (endpoint, id) => api.unsubscribePush(endpoint, authToken, id),
    })).catch((error) => {
      console.warn('Push subscription cleanup failed while clearing session:', error);
    });
  }, []);

  const clearAuthenticatedSession = useCallback((
    authToken = getToken(),
    expectedSessionRevision = getAuthRevision(),
  ) => {
    if (!isCurrentAuthSession(authToken, expectedSessionRevision)) return;
    void releaseSessionPush(authToken, expectedSessionRevision);
    disconnectWS();
    setToken(null);
    clearStoredUserProfile();
    setUser(null);
    setShowAccountSwitcher(false);
    setOnlineUsers({});
    setTaskDraft(null);
    setEmptyTaskSelectedAgent(null);
    setCloudArtifactsRequest(null);
    setStandaloneCloudArtifactsRequest(null);
    setStandaloneCloudArtifactsTab('active');
    setRelayAdminPath(null);
    setShowWorkspaceOnboardingReplay(false);
    setWorkspaceOnboardingDismissedInSession(false);
    composerQueueStore.clear();
    clearOfficeVersionsForUser(user?.uid);
    composerDraftStoreRef.current?.clearPersisted?.();
    clearPersistedComposerDrafts();
    resetComposerDraftStore(composerDraftStoreRef);
    composerDraftOwnerRef.current = '';
    setActiveView('chats');
    setActiveTopic(null);
  }, [composerQueueStore, user?.uid, setActiveTopic, releaseSessionPush]);

  useEffect(() => {
    if (restoreRevision === null) return undefined;
    const requestToken = getToken();
    if (!requestToken) return undefined;

    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted
      && isCurrentAuthSession(requestToken, restoreRevision);
    // Bound the entire restore, including stalled response bodies after headers arrive.
    const deadline = setTimeout(() => {
      if (!isCurrent()) return;
      controller.abort();
      setSessionRestoreError('连接超时，暂时无法读取账号信息。');
    }, SESSION_RESTORE_TIMEOUT_MS);
    setSessionRestoreError('');
    api.getMe({ signal: controller.signal })
      .then((profile) => {
        if (!isCurrent()) return;
        const normalized = normalizeUserProfile(profile);
        if (!normalized) throw new Error('Profile recovery returned no valid user');
        recoveredProfileRef.current = {
          token: requestToken,
          revision: restoreRevision,
        };
        persistUser(normalized);
      })
      .catch((error) => {
        if (!isCurrent()) return;
        if (isInvalidSessionError(error)) {
          clearAuthenticatedSession(requestToken, restoreRevision);
          return;
        }
        console.warn('Failed to recover the current user profile:', error);
        setSessionRestoreError(describeResourceLoadError(error, '账号信息'));
      })
      .finally(() => clearTimeout(deadline));

    return () => {
      clearTimeout(deadline);
      controller.abort();
    };
  }, [clearAuthenticatedSession, persistUser, restoreRevision, sessionRestoreAttempt]);

  useEffect(() => {
    if (!sessionRestoreError || restoreRevision === null) return undefined;
    window.addEventListener('online', retrySessionRestore);
    return () => window.removeEventListener('online', retrySessionRestore);
  }, [restoreRevision, retrySessionRestore, sessionRestoreError]);

  // WebSocket message handler
  const handleWSMessage = useCallback((msg) => {
    if (msg._type === 'ws_auth_expired') {
      clearAuthenticatedSession();
      return;
    }
    if (msg._type === 'ws_open') {
      setWsStatus('connected');
      return;
    }
    if (msg._type === 'ws_connecting') {
      setWsStatus(msg.attempt > 0 ? 'reconnecting' : 'connecting');
      return;
    }
    if (msg._type === 'ws_close') {
      setWsStatus('reconnecting');
      return;
    }

    const notificationToast = cloudArtifactNotificationToast(msg);
    if (notificationToast) {
      feedback.notify(notificationToast);
      return;
    }

    if (msg.meta && msg.meta.sub) {
      setOnlineUsers((prev) => {
        const next = { ...prev };
        for (const u of msg.meta.sub) {
          if (!u.uid) continue;
          next[u.uid] = Boolean(u.online);
        }
        return next;
      });
    }

    if (msg.pres) {
      const uid = parseUid(msg.pres.src);
      if (uid > 0) {
        setOnlineUsers((prev) => {
          const next = { ...prev };
          if (msg.pres.what === 'on') {
            next[uid] = true;
          } else if (msg.pres.what === 'off') {
            next[uid] = false;
          }
          return next;
        });
      }
    }
  }, [clearAuthenticatedSession, setActiveTopic]);

  useEffect(() => {
    if (user?.uid) {
      connectWS(handleWSMessage);
    }
    return () => {
      if (user?.uid) disconnectWS();
    };
  }, [user?.uid, handleWSMessage]);

  useEffect(() => {
    sendWSActiveTopic(user?.uid ? visibleTopicId : '');
  }, [visibleTopicId, user?.uid]);

  useEffect(() => {
    if (!user?.uid) return undefined;

    const syncPageVisibility = () => sendWSPageVisibility(document.visibilityState);
    let hiddenAt = 0;
    const recoverConnection = (force = false) => {
      if (document.visibilityState !== 'visible' || navigator.onLine === false) return;
      if (force) reconnectWS(handleWSMessage);
      else connectWS(handleWSMessage);
    };
    const handleVisibilityChange = () => {
      syncPageVisibility();
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
        return;
      }
      sendWSPageFocus(document.hasFocus());
      const suspendedLongEnoughToStale = hiddenAt > 0 && Date.now() - hiddenAt >= 30000;
      recoverConnection(suspendedLongEnoughToStale);
      hiddenAt = 0;
    };
    const handlePageShow = (event) => recoverConnection(Boolean(event.persisted));
    const handleOnline = () => recoverConnection(true);
    const handleFocus = () => {
      sendWSPageFocus(true);
      recoverConnection(false);
    };
    const handleBlur = () => sendWSPageFocus(false);

    syncPageVisibility();
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pageshow', handlePageShow);
    window.addEventListener('online', handleOnline);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('blur', handleBlur);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pageshow', handlePageShow);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('blur', handleBlur);
    };
  }, [user?.uid, handleWSMessage]);

  useEffect(() => {
    setTaskDraft(null);
    setEmptyTaskSelectedAgent(null);
    if (!user?.uid) {
      _setActiveTopic(null);
      return;
    }

    const stored = readStoredTopic(user.uid);
    _setActiveTopic(stored);
    if (!stored?.topicId?.startsWith('grp_')) {
      return;
    }

    let cancelled = false;
    const groupId = stored.groupId || Number(stored.topicId.slice(4));
    api.getGroupInfo(groupId)
      .catch((error) => {
        if (cancelled) return;
        if (!shouldForgetStoredTopic(error)) {
          console.warn('Failed to validate the restored task; keeping it for retry:', error);
          return;
        }
        _setActiveTopic((current) => {
          if (current?.topicId !== stored.topicId) return current;
          writeStoredTopic(user.uid, null);
          return null;
        });
      });
    return () => {
      cancelled = true;
    };
  }, [user?.uid]);

  useEffect(() => {
    if (!user?.uid) return;
    const requestToken = getToken();
    const requestSessionRevision = getAuthRevision();
    if (!requestToken) return undefined;

    const recoveredProfile = recoveredProfileRef.current;
    if (recoveredProfile?.token === requestToken
      && recoveredProfile.revision === requestSessionRevision) {
      recoveredProfileRef.current = null;
      return undefined;
    }

    let cancelled = false;
    api.getMe()
      .then((profile) => {
        if (!cancelled && isCurrentAuthSession(requestToken, requestSessionRevision)) {
          const normalized = normalizeUserProfile(profile);
          if (normalized) persistUser(normalized);
        }
      })
      .catch((error) => {
        console.warn('Failed to refresh current user profile:', error);
        if (!cancelled && isInvalidSessionError(error)
          && isCurrentAuthSession(requestToken, requestSessionRevision)) {
          clearAuthenticatedSession(requestToken, requestSessionRevision);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [user?.uid, persistUser, clearAuthenticatedSession]);

  useEffect(() => {
    if (!user?.uid) return;

    const params = new URLSearchParams(search);
    if (params.get('relay_login') !== '1') return;

    let cancelled = false;
    const fallBackToRelayPanel = () => {
      params.delete('relay_login');
      const nextSearch = params.toString();
      const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
      navigateBrowserPath(nextUrl, { replace: true });
      setShowRelayModal(true);
    };

    api.createRelaySession()
      .then((session) => {
        if (!cancelled && session?.url) {
          window.location.href = session.url;
        } else if (!cancelled) {
          fallBackToRelayPanel();
        }
      })
      .catch((error) => {
        console.warn('Failed to create relay login session:', error);
        if (!cancelled) {
          fallBackToRelayPanel();
        }
      });

    return () => {
      cancelled = true;
    };
  }, [search, user?.uid]);

  const handleIdentityComplete = async (displayName) => {
    const updatedUser = normalizeUserProfile(
      await api.updateMe(displayName, user?.avatar_url || ''),
    );
    let nextUser = updatedUser
      ? {
        ...user,
        ...updatedUser,
        created_at: updatedUser.created_at || user?.created_at || '',
      }
      : user;

    // Older API deployments did not include created_at in the profile-update
    // response. Refresh once before entering the workspace so the new-account
    // guide cannot be suppressed by an incomplete cached profile.
    if (!nextUser?.created_at) {
      try {
        const refreshedUser = normalizeUserProfile(await api.getMe());
        if (refreshedUser) nextUser = refreshedUser;
      } catch {
        // The name was saved successfully; profile refresh can retry normally
        // after navigation instead of trapping the user on this step.
      }
    }

    if (nextUser?.uid && isWorkspaceOnboardingNewUser(nextUser)) {
      const hintKey = firstVisitTourStorageKey(nextUser.uid);
      if (!readStorageValue(hintKey)) writeStorageValue(hintKey, 'welcome');
    }
    persistUser(nextUser);
    window.dispatchEvent(new Event('cc:data-changed'));
    navigateBrowserPath(postAuthenticationPathFromSearch(search), { replace: true });
  };

  const handleLogout = async () => {
    const authToken = getToken();
    const revision = getAuthRevision();
    if (otherAccounts(user?.uid).length && !await feedback.confirm({
      title: '退出登录？',
      message: '当前标签页的所有账号都会退出，未发送的草稿也会清除。',
      confirmLabel: '退出登录',
      cancelLabel: '取消',
      tone: 'danger',
    })) return;
    clearAuthenticatedSession(authToken, revision);
  };

  const openAccountSwitcher = () => {
    setShowProfilePopover(false);
    setShowAccountSwitcher({});
  };

  const beforeAccountSwitch = async ({ token, revision }, signal) => {
    persistComposerDraftStore(composerDraftStoreRef.current);
    // A cancelled browser navigation keeps this document and its original
    // account alive. Reconcile that account's push registration as well.
    signal.addEventListener('abort', () => {
      if (isCurrentAuthSession(token, revision)) {
        window.dispatchEvent(new Event('cc:account-switch-cancelled'));
      }
    }, { once: true });
    await releaseSessionPush(token, revision, signal);
  };

  const handleUserUpdated = (nextUser) => {
    persistUser(normalizeUserProfile(nextUser));
    window.dispatchEvent(new Event('cc:data-changed'));
  };

  const handleTopicUpdated = (nextTopic) => {
    setActiveTopic((prev) => {
      if (!prev || prev.topicId !== nextTopic.topicId) return prev;
      return { ...prev, ...nextTopic };
    });
  };

  const handleRenameActiveTopic = useCallback(async (nextName) => {
    const topic = activeTopic;
    if (!topic?.topicId) return;

    try {
      if (topic.isGroup || topic.topicId.startsWith('grp_')) {
        const groupId = Number(topic.groupId || topic.topicId.slice(4));
        if (!groupId) throw new Error('无法识别当前协作任务');
        await api.updateGroup(groupId, nextName, topic.avatar_url || '');
      } else {
        await api.updateConversationTitle(topic.topicId, nextName);
      }

      setActiveTopic((current) => (
        current?.topicId === topic.topicId ? { ...current, name: nextName } : current
      ));
      window.dispatchEvent(new Event('cc:data-changed'));
      feedback.notify({ tone: 'success', message: '对话标题已更新' });
    } catch (error) {
      feedback.notify({ tone: 'error', title: '修改标题失败', message: error.message || '请稍后重试' });
      throw error;
    }
  }, [activeTopic, feedback, setActiveTopic]);

  const resolveAgentTopic = useCallback(async (agent) => {
    const agentUid = agent?.uid || agent?.id;
    if (!agentUid) throw new Error('请选择一个可用的 Agent');

    const res = await api.openAgent(agentUid);
    const opened = res.agent || agent;
    const topicId = opened.topic_id || res.topic || agent.topic_id;
    if (!topicId) throw new Error('暂时无法打开所选 Agent');
    let conversationName = '';

    if (topicId) {
      try {
        const conversations = await api.getConversations();
        conversationName = (conversations.conversations || [])
          .find((conversation) => conversation.id === topicId)?.name || '';
      } catch (error) {
        console.warn('Failed to resolve the conversation title:', error);
      }
    }

    return {
      topicId,
      name: conversationName
        || opened.display_name
        || agent.display_name
        || agent.username,
      isGroup: false,
      avatar_url: opened.avatar_url || agent.avatar_url,
      friendId: opened.uid || agentUid,
      isBot: true,
    };
  }, []);

  const createAgentTaskTopic = useCallback(async (agent, draft = {}) => {
    const revision = getAuthRevision();
    const taskName = (isTide && (await import('../utils/tide-tasks')).briefTitle(draft.text)) || buildAgentTaskName(agent, draft);
    if (revision !== getAuthRevision()) throw new Error('账号已切换，请重试');
    return createAgentTaskTopicRecord({
      agent,
      taskName,
      projectId: draft.projectId,
      projectName: draft.projectName,
    });
  }, [isTide]);

  const titleJobs = useRef(new Map());
  const [titleStatus, setTitleStatus] = useState({});
  const generateTitle = useCallback(async (topic, agent, source) => {
    if (!topic?.groupId || titleJobs.current.has(topic.topicId)) return;
    const id = topic.topicId;
    const revision = getAuthRevision();
    const active = () => getAuthRevision() === revision && titleJobs.current.get(id) === revision;
    titleJobs.current.set(id, revision);
    setTitleStatus(prev => ({...prev, [id]:'busy'}));
    let failed = false;
    try {
      if (source) {
        await new Promise(resolve => setTimeout(resolve, 1800));
        if (!active() || !taskModelEnabled(user?.uid)) return;
      }
      const { summarizeTask } = await import('../utils/tide-tasks');
      const name = await summarizeTask(api,topic,agent,source,active);
      if (name && active()) {
        setActiveTopic(prev => prev?.topicId === id && prev.name === topic.name ? {...prev,name} : prev);
        window.dispatchEvent(new Event('cc:data-changed'));
      }
    } catch (error) {
      if (active()) {
        failed = true;
        feedback.notify({tone:'warning',message:'任务标题生成失败，点击标题旁的星光重试。' + (error.name === 'AbortError' ? '模型响应超时。' : error.message || '')});
      }
    } finally {
      if (titleJobs.current.get(id) === revision) {
        titleJobs.current.delete(id);
        setTitleStatus(prev => {
          const next = {...prev};
          if (failed) next[id] = 'failed';
          else delete next[id];
          return next;
        });
      }
    }
  }, [feedback,setActiveTopic,user?.uid]);
  const initialAgentReplyRef = useRef(null);
  const activateResolvedTopic = useCallback((nextTopic, initialReply) => {
    if (!nextTopic?.topicId) return;
    initialAgentReplyRef.current = initialReply?.agentUid && initialReply?.messageId
      ? { messageId: initialReply.messageId, agentUid: initialReply.agentUid, topicId: nextTopic.topicId,
        message: initialReply.message, agent: initialReply.agent, motion: initialReply.motion } : null;
    setTaskDraft(null);
    setEmptyTaskSelectedAgent(null);
    setActiveTopic(nextTopic);
    if (isTide && initialReply?.titleSource) void generateTitle(nextTopic,{uid:initialReply.agentUid},initialReply.titleSource);
  }, [setActiveTopic,generateTitle,isTide]);
  const takeInitialAgentReply = useCallback((topicId) => {
    const reply = initialAgentReplyRef.current;
    // Both development mount effects can read the same handoff before it expires.
    if (reply) queueMicrotask(() => {
      if (initialAgentReplyRef.current === reply) initialAgentReplyRef.current = null;
    });
    return reply?.topicId === topicId ? reply : null;
  }, []);

  const startPublicationRepair = useCallback(async ({ agent, entryRequestId, isCurrent }) => {
    const created = await createPublicationRepairTopic({ agent, entryRequestId, userUid: user?.uid, isCurrent });
    if (!created || !isCurrent()) return;
    setStandaloneCloudArtifactsRequest(null);
    setMessageLocationRequest(null);
    activateResolvedTopic(created);
    setActiveView('chats');
    setMobileSidebarOpen(false);
    window.dispatchEvent(new Event('cc:data-changed'));
  }, [activateResolvedTopic, user?.uid]);

  const syncTaskContextDraft = useCallback((next) => {
    const current = readComposerTaskContextDraft(
      composerDraftStoreRef.current,
      NEW_TASK_DRAFT_KEY,
    );
    if (taskContextMatches(current, next)) return;
    writeComposerTaskContextDraft(composerDraftStoreRef.current, NEW_TASK_DRAFT_KEY, next);
    persistComposerDraftStore(composerDraftStoreRef.current);
  }, []);

  const handleSidebarTopicSelect = useCallback((topic) => {
    setTaskDraft(null);
    setEmptyTaskSelectedAgent(null);
    setMessageLocationRequest(null);
    setActiveView('chats');
    setActiveTopic(topic);
    setMobileSidebarOpen(false);
  }, [setActiveView, setActiveTopic]);

  const handleNewTask = useCallback(async (options = {}) => {
    const transition = draftTaskCoordinatorRef.current.acquire();
    if (!transition) {
      feedback.notify({ message: '正在处理当前任务，请稍后重试。' });
      return;
    }

    try {
      const store = composerDraftStoreRef.current;
      let destination = options;
      if (hasNewTaskDraftPayload(store)) {
        const { identity } = draftTaskContextRef.current;
        const authRevision = getAuthRevision();
        const token = getToken();
        const discard = await feedback.confirm({
          title: '有一份未发送的草稿',
          message: '继续编辑会保留草稿及原来的助手和项目。',
          confirmLabel: '放弃草稿并新建',
          cancelLabel: '继续编辑草稿',
          tone: 'danger',
        });
        const currentContext = draftTaskContextRef.current;
        // A wheel selection can settle while the dialog is open. It changes
        // the send target, but the user is still deciding about the same draft.
        if (currentContext.identity !== identity || composerDraftStoreRef.current !== store
          || getAuthRevision() !== authRevision || getToken() !== token) return;
        if (discard) {
          if (viewerUid) removeStorageValue(firstSendStorageKey(viewerUid), 'sessionStorage');
          // Clear the mounted composer's value before its layout cleanup reads
          // the textarea, so unmounting cannot save the discarded text again.
          flushSync(() => {
            invalidateComposerDraftRevision(store, NEW_TASK_DRAFT_KEY);
            writeComposerInputDraft(store, NEW_TASK_DRAFT_KEY, '');
            writeComposerAttachmentDraft(store, NEW_TASK_DRAFT_KEY, []);
            writeComposerPhoneUploadSession(store, NEW_TASK_DRAFT_KEY, null);
          });
        } else {
          if (currentContext.activeView === 'chats' && !currentContext.activeTopicId) {
            setMobileSidebarOpen(false);
            return;
          }
          destination = readComposerTaskContextDraft(store, NEW_TASK_DRAFT_KEY) || {};
        }
      } else {
        // A file upload may still be pending even when the draft is empty.
        if (viewerUid) removeStorageValue(firstSendStorageKey(viewerUid), 'sessionStorage');
        invalidateComposerDraftRevision(store, NEW_TASK_DRAFT_KEY);
      }

      if (destination.idea) {
        // A standalone gallery handoff can land on an already mounted composer.
        // Sync its textarea before changing the key: cleanup saves the DOM value.
        flushSync(() => writeComposerInputDraft(store, NEW_TASK_DRAFT_KEY, destination.idea));
      }
      const agent = destination.agent || null;
      const agentUid = agent?.uid || agent?.id || 'new-task';
      const projectId = Math.max(0, Number(destination.projectId) || 0);
      const projectName = projectId > 0 ? String(destination.projectName || '') : '';
      taskDraftSequenceRef.current += 1;
      setStandaloneCloudArtifactsRequest(null);
      setEmptyTaskSelectedAgent(agent);
      setActiveTopic(null);
      setActiveView('chats');
      setTaskDraft({ agent, key: `${agentUid}:${taskDraftSequenceRef.current}`, projectId, projectName });
      syncTaskContextDraft({ agent, projectId, projectName, deviceId: destination.deviceId });
      persistComposerDraftStore(store);
      setMobileSidebarOpen(false);
    } finally {
      transition.release();
    }
  }, [feedback, setActiveTopic, setActiveView, syncTaskContextDraft, viewerUid]);

  useEffect(() => {
    const seq = takeSelection(viewerUid);
    if (!seq) return;
    const revision = getAuthRevision();
    referenceDraft(seq).then(idea => {
      if (revision === getAuthRevision()) handleNewTask({idea});
    }).catch(error => {
      if (revision === getAuthRevision()) feedback.notify({message:error.message});
    });
  }, [viewerUid, handleNewTask, feedback]);

  const handleStartAgentTask = useCallback((agent, options = {}) => {
    if (!agent?.uid && !agent?.id) return;
    handleNewTask({ ...options, agent });
  }, [handleNewTask]);

  const handleEmptyTaskSelectedAgentChange = useCallback((agent) => {
    setEmptyTaskSelectedAgent(agent);
    if (!agent) return;
    setTaskDraft((current) => current && current.agent !== agent
      ? { ...current, agent }
      : current);
    const current = readComposerTaskContextDraft(
      composerDraftStoreRef.current,
      NEW_TASK_DRAFT_KEY,
    );
    const projectId = taskDraft
      ? Number(taskDraft.projectId || 0)
      : Number(current?.projectId || 0);
    const projectName = projectId > 0
      ? String(taskDraft?.projectName || current?.projectName || '')
      : '';
    syncTaskContextDraft({ agent, projectId, projectName, deviceId: current?.deviceId });
  }, [syncTaskContextDraft, taskDraft]);

  const handleDraftDeviceChange = (deviceId) => {
    if (draftStore !== composerDraftStoreRef.current || draftTaskContextRef.current.activeTopicId) return false;
    const transition = draftTaskCoordinatorRef.current.acquire();
    if (!transition) {
      feedback.notify({ message: '正在处理当前任务，请稍后再切换电脑。' });
      return false;
    }
    try {
      const current = readComposerTaskContextDraft(draftStore, NEW_TASK_DRAFT_KEY);
      syncTaskContextDraft({ ...current, agent: draftAgent, deviceId });
      return true;
    } finally {
      transition.release();
    }
  };

  const createDraftAgentTaskTopic = useCallback(async (agent, draft = {}) => {
    const authRevision = getAuthRevision();
    const token = getToken();
    const sameSession = () => getAuthRevision() === authRevision && getToken() === token;
    const { identity } = draftTaskContextRef.current;
    const agentId = agent.uid || agent.id;
    const checkDraft = () => {
      const current = draftTaskContextRef.current;
      if (!sameSession() || current.identity !== identity
        || (current.agentId && String(current.agentId) !== String(agentId))) {
        throw new Error('任务已切换，请在当前任务中重新选择设备。');
      }
    };
    const deviceId = readComposerTaskContextDraft(composerDraftStoreRef.current, NEW_TASK_DRAFT_KEY)?.deviceId || '';
    const result = await draftTaskCoordinatorRef.current.ensure(async () => {
      const created = await createAgentTaskTopic(agent, {
        ...draft,
        projectId: taskDraft
          ? Number(taskDraft.projectId || 0)
          : Number(persistedTaskContext?.projectId || 0),
        projectName: taskDraft
          ? String(taskDraft.projectName || '')
          : String(persistedTaskContext?.projectName || ''),
      });
      const topic = {
        ...created,
        // A task with a possible first message may never be recycled as an
        // empty draft (including by a later device/annotation rollback).
        beginSend: () => draftTaskCoordinatorRef.current.forget(),
        rollback: async () => {
          if (!sameSession()) return false;
          try {
            await api.disbandGroup(created.groupId);
            draftTaskCoordinatorRef.current.forget();
            return true;
          } catch { return false; }
        },
      };
      // If cleanup failed after an ambiguous write, a retry must read the
      // same task again, even when the user has since switched back to cloud.
      return { topic, deviceWriteAttempted: false };
    });
    if (!deviceId && !result.deviceWriteAttempted) return result.topic;
    try {
      const topicId = result.topic.topicId;
      checkDraft();
      const snapshot = await api.getConversationDevice(topicId, agentId).catch(() => {
        throw new Error('暂时无法读取任务设备，请重试。');
      });
      checkDraft();
      if (deviceId && !snapshot.devices?.some(device =>
        device.deviceId === deviceId && device.routable
        && (!device.ownerUserId || device.ownerUserId === `usr${user.uid}`))) {
        throw new Error('所选电脑已离线或不可用，请重新选择任务设备。');
      }
      const matches = selection => deviceId
        ? selection?.selected_device_id === deviceId && selection.status === 'selected'
          && Number(selection.selected_owner_uid) === Number(user.uid)
        : selection?.status === 'unspecified';
      if (!matches(snapshot)) {
        result.deviceWriteAttempted = true;
        const confirmed = await api.confirmConversationDevice(topicId, agentId, deviceId, snapshot.revision).catch(() => {
          throw new Error('任务设备尚未确认，请检查设备后重试。');
        });
        checkDraft();
        if (!matches(confirmed)) throw new Error('任务设备尚未确认，请检查设备后重试。');
      }
      return result.topic;
    } catch (error) {
      await result.topic.rollback();
      throw error;
    }
  }, [createAgentTaskTopic, persistedTaskContext?.projectId, persistedTaskContext?.projectName, taskDraft, user?.uid]);

  const draftProjectId = taskDraft?.projectId || persistedTaskContext?.projectId || 0;
  draftTaskContextRef.current = {
    identity: `${user?.uid || ''}|${activeTopicId}|${taskDraft?.key || taskDraftSequenceRef.current}|${draftProjectId}`,
    agentId: emptyTaskSelectedAgent?.uid || emptyTaskSelectedAgent?.id || '',
    activeView,
    activeTopicId,
  };
  standaloneRequestRef.current = standaloneCloudArtifactsRequest;
  const acquireDraftTaskTransition = useCallback(() => draftTaskCoordinatorRef.current.acquire(), []);

  const startStandaloneAnnotation = useCallback(async (app, { signal } = {}) => {
    const request = standaloneRequestRef.current;
    const agent = draftAgent;
    const agentUid = Number(agent?.uid || agent?.id || 0);
    if (!request || !agentUid || agentUid !== Number(request.agentUid)
      || (app.agent && Number(app.agent) !== agentUid)) {
      throw new Error('请切换到该应用所属的助手后再批注。');
    }
    const transition = acquireDraftTaskTransition();
    if (!transition) throw new Error('正在创建任务或发送消息，请稍候重试。');
    try {
      const created = await createDraftAgentTaskTopic(agent, {
        text: readComposerInputDraft(composerDraftStoreRef.current, NEW_TASK_DRAFT_KEY)
          || `${app.title || app.id} · 标注`,
      });
      if (!transition.isCurrent() || signal?.aborted || standaloneRequestRef.current !== request) return;
      pendingDraftTransferRef.current = {
        topicId: created.topicId, store: composerDraftStoreRef.current,
        authRevision: getAuthRevision(), token: getToken(),
      };
      cloudArtifactsRequestSequenceRef.current += 1;
      setCloudArtifactsRequest({
        requestId: cloudArtifactsRequestSequenceRef.current,
        topicId: created.topicId, agentUid, initialTab: 'gateway',
        app: { ...app }, startAnnotation: true,
      });
      activateResolvedTopic(created);
      rememberLastTaskAgent(user?.uid, agent);
      window.dispatchEvent(new Event('cc:data-changed'));
    } finally { transition.release(); }
  }, [acquireDraftTaskTransition, activateResolvedTopic, createDraftAgentTaskTopic,
    draftAgent, taskDraft, user?.uid]);

  // The old composer's layout cleanup flushes its latest input before this
  // effect. Transfer that flushed draft, then invalidate late upload callbacks.
  useEffect(() => {
    const transfer = pendingDraftTransferRef.current;
    if (!transfer) return;
    pendingDraftTransferRef.current = null;
    if (transfer.topicId !== activeTopic?.topicId || transfer.authRevision !== getAuthRevision()
      || transfer.token !== getToken() || transfer.store !== composerDraftStoreRef.current) return;
    const store = transfer.store;
    writeComposerInputDraft(store, transfer.topicId, readComposerInputDraft(store, NEW_TASK_DRAFT_KEY));
    writeComposerAttachmentDraft(store, transfer.topicId, readComposerAttachmentDraft(store, NEW_TASK_DRAFT_KEY));
    writeComposerPhoneUploadSession(store, transfer.topicId, readComposerPhoneUploadSession(store, NEW_TASK_DRAFT_KEY));
    invalidateComposerDraftRevision(store, NEW_TASK_DRAFT_KEY);
    writeComposerInputDraft(store, NEW_TASK_DRAFT_KEY, '');
    writeComposerAttachmentDraft(store, NEW_TASK_DRAFT_KEY, []);
    writeComposerPhoneUploadSession(store, NEW_TASK_DRAFT_KEY, null);
    writeComposerTaskContextDraft(store, NEW_TASK_DRAFT_KEY, null);
    persistComposerDraftStore(store);
  }, [activeTopic?.topicId]);

  const activateAgentTopic = useCallback(async (agent) => {
    const nextTopic = await resolveAgentTopic(agent);
    activateResolvedTopic(nextTopic);
    return nextTopic;
  }, [activateResolvedTopic, resolveAgentTopic]);

  const handleDesktopConnected = async (device) => {
    try {
      const agentUid = device?.botUid;
      if (!agentUid) {
        closeDesktopConnectModal();
        window.dispatchEvent(new Event('cc:data-changed'));
        return;
      }
      const res = await api.getAgents();
      const agent = (res.agents || []).find((candidate) => String(candidate.uid || candidate.id) === String(agentUid));
      if (agent) await activateAgentTopic(agent);
      closeDesktopConnectModal();
      window.dispatchEvent(new Event('cc:data-changed'));
    } catch (error) {
      console.warn('Failed to open connected desktop agent:', error);
    }
  };

  const handleSearchResultSelect = useCallback((result) => {
    if (!result?.topicId) return;
    const targetMessageId = Number(result.messageId) || 0;
    messageLocationSequenceRef.current += 1;
    setTaskDraft(null);
    setActiveView('chats');
    setActiveTopic({
      topicId: result.topicId,
      name: result.source || result.topicId,
      isGroup: result.isGroup || result.topicId.startsWith('grp_'),
      groupId: result.groupId,
      avatar_url: result.avatarUrl,
    });
    setMessageLocationRequest(targetMessageId ? {
      topicId: result.topicId,
      messageId: targetMessageId,
      requestId: messageLocationSequenceRef.current,
    } : null);
    setSearchOpen(false);
    setMobileSidebarOpen(false);
  }, [setActiveTopic]);

  const openPersonalHomeTopic = (topic, location) => {
    activateResolvedTopic(topic);
    setActiveView('chats');
    setMessageLocationRequest(location ? {
      topicId: topic.topicId,
      messageId: location.messageId,
      requestId: ++messageLocationSequenceRef.current,
      origin: 'personal-home',
    } : null);
  };

  if ((channelDeviceLink || channelAccountLink) && user) {
    const params = new URLSearchParams(window.location.search);
    return (
      <ChannelDeviceLinkView
        bindingId={params.get('binding_id') || ''}
        linkToken={params.get('link_token') || ''}
        user={user}
      />
    );
  }

  if (!user) {
    if (getToken()) {
      return (
        <SessionRestoreFallback
          error={sessionRestoreError}
          onRetry={retrySessionRestore}
        />
      );
    }
    return null;
  }

  if (isNameOnboardingPathname(pathname)) {
    return (
      <IdentityOnboarding
        initialName={user.display_name || ''}
        onComplete={handleIdentityComplete}
      />
    );
  }

  if (entrySceneKey) {
    return <AgentEntryBindView sceneKey={entrySceneKey} />;
  }

  const openCollaborationManagement = (group) => {
    setManagedGroup(group);
    setMobileSidebarOpen(false);
  };
  const accountPicker = isTide ? {
    user, beforeSwitch: beforeAccountSwitch, onManage: openAccountSwitcher,
    onLogin: initialLogin => setShowAccountSwitcher({ initialLogin }),
    activity: lastCount?.uid === viewerUid ? lastCount : null,
  } : undefined;
  const composerModel = isTide ? {
    ...mobileModelInfo,
    accountPicker,
    assistantPicture: visuals.images?.assistant,
    control: <BotModelSelector tide currentModelName={currentModelName} agentModelState={displayedAgentModel}
      activeAgent={displayedActiveAgent}
      topicId={activeTopicId}
      onSkills={() => { setRealSpace(true); openLibraryTab('skillhub', displayedActiveAgent); }} />,
    scene: tide[0],
    device: () => openDesktopModal('computers'),
    startTask: handleStartAgentTask,
    name: displayedActiveAgent?.display_name || displayedActiveAgent?.name || displayedActiveAgent?.username,
  } : mobileModelInfo;
  const openRelayAdmin = () => setRelayAdminPath((path) => path ?? '/local/usage-admin');
  const renderLocalAssistantBar = (conversationActions = null) => (
    <LocalAssistantBar
      tide={isTide}
      agentModelState={displayedAgentModel}
      activeAgent={displayedActiveAgent}
      deviceAgent={deviceAgent}
      deviceButtonRef={!activeTopic || showOnboardingPreview ? setDeviceGuideTarget : undefined}
      groupDeviceSharing={groupDeviceSharing}
      onManageGroup={groupDeviceSharing && activeTopic?.groupId ? () => openCollaborationManagement(activeTopic) : undefined}
      currentModelName={currentModelName}
      onDownload={() => openDesktopModal('computers', guideEntry === 'device')}
      onOpenCloudArtifacts={showCloudArtifactsAction ? handleOpenCloudArtifacts : undefined}
      topicId={activeTopicId}
      title={activeTopic?.name || taskDraftTitle(taskDraft || persistedTaskContext)}
      journey={journey}
      mobileModelInfo={mobileModelInfo}
      onNewTask={isTide ? () => handleNewTask() : () => setNewTaskRequest((request) => request + 1)}
      summaryState={titleStatus[activeTopicId]}
      onSummarize={isTide && activeTopic?.isAgentTask && ownedTaskAgent(displayedActiveAgent || deviceAgent)
        ? () => {
          if (!taskModelEnabled(user?.uid)) {
            feedback.notify({message:'请先在设置的外观与主题中开启「使用模型命名和整理任务」。'});
            return;
          }
          void generateTitle(activeTopic, displayedActiveAgent || deviceAgent);
        } : undefined}
      onRenameTitle={activeTopic ? handleRenameActiveTopic : undefined}
      relayAdminAllowed={relayAdminAllowed}
      onOpenRelayAdmin={openRelayAdmin}
      onOpenServiceAgents={!isTide && serviceAgentsAllowed ? () => setServiceAgentsOpen(true) : undefined}
      conversationActions={conversationActions}
    />
  );
  const localAssistantBar = renderLocalAssistantBar();
  const leaveSkills = action => {
    if (tideSkills && skillHubNavigateRef.current) return skillHubNavigateRef.current(action);
    action();
  };
  const skillsPanel = (
    <div className="cc-library-panel" role={tideSkills ? "region" : "tabpanel"} id="cc-library-skills-panel" aria-labelledby={tideSkills ? 'qj-skills-tab' : 'cc-library-skills-tab'}
      hidden={activeView !== 'skillhub'} data-loading-region="">
      {activeView === 'skillhub' && (
        <Suspense fallback={<SecondaryViewLoading kind="skills" label="正在读取能力" />}>
          <SkillHubView
            key={user?.uid}
            user={user}
            qingjian={tideSkills}
            agentPickerContainer={tideSkills ? null : libraryHeaderControls}
            gallerySearchContainer={tideSkills ? libraryHeaderControls : null}
            tourStep={libraryTourStep} onTourStep={setLibraryTourStep} onTourFinish={returnFromLibrary}
            viewStateRef={skillHubViewStateRef}
            installQueues={skillInstallQueues}
            initialAgent={skillHubInitialAgent}
            skillHubUpdateSummary={skillHubUpdateSummary}
            onRegisterSkillHubCatalogue={registerSkillHubCatalogue}
            onRefreshSkillHubUpdateSummary={refreshSkillHubUpdateSummary}
            onStartPublicationRepair={startPublicationRepair}
            onRegisterNavigation={registerSkillHubNavigation}
            embedded
          />
        </Suspense>
      )}
    </div>
  );

  return (
    <div
      ref={appShellRef}
      data-tide-space={isTide && activeView !== 'chats' ? activeView : undefined}
      className={`v3-app${isSidebarResizing ? ' sidebar-resizing' : ''}${mobileSidebarOpen ? ' mobile-sidebar-open' : ''}`}
      data-sidebar-motion={sidebarMotion}
      style={{ '--cc-sidebar-user-width': `${appSidebarWidth}px` }}
      onTouchStart={onMobileTouchStart}
      onTouchMove={onMobileTouchMove}
      onTouchEnd={onMobileTouchEnd}
      onTouchCancel={() => { mobileGestureRef.current = null; }}
    >
      <button type="button" className="cc-skip-main" onClick={() => {
        const area = document.getElementById('catsco-main-content');
        const composer = area?.querySelector('textarea.v3-composer-input:not(:disabled)');
        (composer || area)?.focus({ preventScroll: true });
      }}>跳到主内容</button>
      {shouldMountLiquidFlowBackground(theme) && <LiquidFlowBackground />}
      {isMobileSidebar && (
        <button
          type="button"
          className="v3-mobile-sidebar-backdrop"
          disabled={!mobileSidebarOpen}
          aria-hidden={!mobileSidebarOpen}
          onClick={() => setMobileSidebarOpen(false)}
          aria-label="关闭左侧栏"
        />
      )}
      <div
        id="catsco-function-sidebar"
        className={`v3-sidebar${appSidebarCollapsed ? ' collapsed' : ''}${mobileSidebarOpen ? ' open' : ''}`}
        data-cc-tooltips="off"
      >
        {isTide && <TideRail view={activeView} create={handleNewTask} library={tab => { setRealSpace(false); openLibraryTab(tab); }} vault={openPersonalHome} />}
        {!isTide && <div className="v3-sidebar-header">
          <div className="v3-brand-title" aria-hidden={appSidebarCollapsed}>
            <span className="catsco-brand-mark" aria-hidden="true" />
            <span className="catsco-brand-name" aria-label="CatsCo">CatsCo</span>
          </div>
          <div className="v3-sidebar-header-actions">
            {!appSidebarCollapsed && (
              <button
                className="v3-sidebar-collapse-btn v3-sidebar-header-search-btn"
                type="button"
                onClick={() => setSearchOpen(true)}
                aria-label="打开全局搜索"
                aria-keyshortcuts="Control+K Meta+K"
                title="搜索"
              >
                <Search size={18} aria-hidden="true" />
              </button>
            )}
            <button
              className="v3-sidebar-collapse-btn v3-sidebar-desktop-collapse-btn"
              type="button"
              onClick={toggleAppSidebar}
              aria-controls="catsco-function-sidebar"
              aria-expanded={!appSidebarCollapsed}
              aria-label={appSidebarCollapsed ? '展开左侧栏' : '收起左侧栏'}
              title={appSidebarCollapsed ? '展开左侧栏' : '收起左侧栏'}
            >
              {appSidebarCollapsed ? <SidebarOpen size={18} /> : <SidebarClose size={18} />}
            </button>
          </div>
        </div>}
        <div className="cc-sidebar-content-shell">
          <SidebarContent
            shortcutsRef={shortcutsRef}
            onCompletedCount={isTide ? reportCompleted : undefined}
            tide={theme === 'tide'}
            dialogReturnFocusRef={profileTriggerRef}
            activeTopic={visibleTopicId || null}
            onSelectTopic={handleSidebarTopicSelect}
            onOpenSearch={() => setSearchOpen(true)}
            onStartAgentTask={handleStartAgentTask}
            onNewTask={handleNewTask}
            onOpenSkillHub={(agentId, agent) => {
              openLibraryTab('skillhub', agent || { uid: agentId, id: agentId });
            }}
            onOpenCloudArtifacts={handleOpenManagedAgentArtifacts}
            newTaskRequest={newTaskRequest}
            user={user}
            onlineUsers={onlineUsers}
            compact={!isTide && appSidebarCollapsed}
            unsentTopics={unsentTopics}
            additionalSidebarTools={!isTide && <>
              <RecentAppTrigger uid={user.uid} key={user.uid} onOpen={openRecentApp}>{trigger => <LibrarySidebarButton
                trigger={trigger}
                buttonRef={setLibraryGuideTarget}
                active={libraryOpen}
                updateCount={skillHubUpdateSummary.userUid === String(user?.uid) ? skillHubUpdateSummary.total : 0}
                onClick={(hasUpdates) => {
                  if (guideEntry === 'library') {
                    setLibraryTourStep('apps');
                    openLibraryTab('skillhub');
                    return;
                  }
                  const tab = hasUpdates ? 'skillhub' : lastLibraryTabRef.current;
                  if (tab !== activeView) openLibraryTab(tab);
                  else setMobileSidebarOpen(false);
                }}
              />}</RecentAppTrigger>
              <button type="button" ref={setPersonalHomeGuideTarget}
                className={`cc-sidebar-primary cc-sidebar-personal-home-entry${activeView === 'personal-home' ? ' active' : ''}`}
                aria-label="个人工作台" aria-current={activeView === 'personal-home' ? 'page' : undefined}
                title="个人工作台" onPointerEnter={event => {
                  if (event.pointerType !== 'touch') void loadPersonalWorkbench().catch(() => {});
                }} onFocus={() => void loadPersonalWorkbench().catch(() => {})} onClick={openPersonalHome}>
                <UserRound size={17} aria-hidden="true" />
                <span>个人工作台</span>
              </button>
            </>}
            onManageGroup={openCollaborationManagement}
          />
        </div>
        
        <button type="button" ref={referralsTriggerRef} className="cc-compact-tool cc-sidebar-invite"
          aria-label={t('referrals_entry')} title={appSidebarCollapsed ? t('referrals_entry') : undefined}
          aria-haspopup="dialog"
          onClick={() => {
            setShowProfilePopover(false);
            referrals.open();
          }}>
          <UserRoundPlus size={17} aria-hidden="true" />
          {!appSidebarCollapsed && <span>{t('referrals_entry')}</span>}
        </button>
        {isTide ? <TideAccount api={api} tasks={completedTasks} agent={draftAgent} user={user} avatar={visuals.images?.rail} triggerRef={profileTriggerRef} active={activeView === 'tide-profile'}
          onHome={() => openHome()} onSettings={() => openPrefs('appearance')}
          onStudio={() => openHome('tide-studio')}
          onAccount={() => setShowRelayModal(true)} onDevices={() => openPrefs('devices')} /> : <ProfileFooter
          triggerRef={profileTriggerRef}
          user={user}
          wsStatus={wsStatus}
          directSettings={mobileProfileSettingsDirect}
          popoverOpen={showProfilePopover && !mobileProfileSettingsDirect}
          onTogglePopover={() => {
            if (mobileProfileSettingsDirect) {
              setShowProfilePopover(false);
              setShowProfileEditor(true);
              return;
            }
            setShowProfilePopover((open) => !open);
          }}
        />}

        {showProfilePopover && !mobileProfileSettingsDirect && (
          <ProfilePopover
            compact={appSidebarCollapsed}
            popoverRef={profilePopoverRef}
            onLogout={() => {
              setShowProfilePopover(false);
              handleLogout();
            }}
          >
            <button type="button" role="menuitem" className="v3-popover-item" onClick={() => { setShowProfilePopover(false); setShowFeedbackModal(true); }}>
              <Frown size={16} strokeWidth={1.8} style={{marginRight: 10}} /> 意见反馈
            </button>
            <button type="button" role="menuitem" className="v3-popover-item" onClick={openWorkspaceOnboardingReplay}>
              <BookOpen size={16} strokeWidth={1.8} style={{marginRight: 10}} /> 新手指引
            </button>
            <button type="button" role="menuitem" className="v3-popover-item" onClick={replayFeatureGuide}>
              <Compass size={16} strokeWidth={1.8} style={{marginRight: 10}} /> 功能引导
            </button>
            <button type="button" role="menuitem" className="v3-popover-item" onClick={() => { setShowProfilePopover(false); openDesktopModal('connect'); }}>
              <Laptop size={16} style={{marginRight: 10}} /> CatsCo 桌面端
            </button>
            <button type="button" role="menuitem" className="v3-popover-item" onClick={() => { setShowProfilePopover(false); setShowRelayModal(true); }}>
              <KeyRound size={16} style={{marginRight: 10}} /> 套餐与权益
            </button>
            {yearReviewEntry.enabled && (
              <button type="button" role="menuitem" className="v3-popover-item" onClick={() => { setShowProfilePopover(false); setShowYearReviewModal(true); }}>
                <CalendarRange size={16} strokeWidth={1.8} style={{marginRight: 10}} /> {DEFAULT_YEAR_REVIEW_YEAR} 年度总结
              </button>
            )}
            <AgentSettingsMenu
              onManage={() => { setShowProfilePopover(false); window.dispatchEvent(new Event('cc:open-agent-manager')); }}
              onAdd={() => { setShowProfilePopover(false); window.dispatchEvent(new Event('cc:open-add-assistant')); }}
            />
            <button type="button" role="menuitem" className="v3-popover-item" onClick={() => { setShowProfilePopover(false); setShowProfileEditor(true); }}>
              <Settings size={16} style={{marginRight: 10}} /> 设置与资料
            </button>
            <button type="button" role="menuitem" className="v3-popover-item" aria-haspopup="dialog" onClick={openAccountSwitcher}>
              <ArrowRightLeft size={16} strokeWidth={1.8} style={{marginRight: 10}} /> 切换账号
            </button>
          </ProfilePopover>
        )}

        <SidebarResizeHandle
          width={appSidebarWidth}
          maxWidth={appSidebarMaxWidth}
          disabled={appSidebarCollapsed || isMobileSidebar}
          onWidthChange={previewAppSidebarWidth}
          onWidthCommit={commitAppSidebarWidth}
          onResizeChange={setIsSidebarResizing}
        />
      </div>
      
      <div className="v3-main">
        {isTide && <TideBrand toggle={toggleAppSidebar} collapsed={appSidebarCollapsed} showName={activeView === 'chats' && !activeTopic} />}
        <button
          type="button"
          className="v3-mobile-sidebar-toggle"
          onClick={toggleAppSidebar}
          aria-label={mobileSidebarOpen ? '关闭左侧栏' : '打开左侧栏'}
          aria-controls="catsco-function-sidebar"
          aria-expanded={mobileSidebarOpen}
        >
          {mobileSidebarOpen
            ? <SidebarClose size={18} aria-hidden="true" />
            : <SidebarOpen size={18} aria-hidden="true" />}
        </button>
        <div className="v3-main-body">
          {/* A view owns its loading handoff; navigation must retire that region. */}
          <div id="catsco-main-content" tabIndex={-1} key={libraryOpen ? 'library' : activeView} data-loading-region="" className="v3-main-content">
            {isTide && realSpace && !tideSkills && ['apps','skillhub'].includes(activeView) &&
              <div className="q-demo"><button onClick={() => { setRealSpace(false); openLibraryTab('apps'); }}>返回展厅</button></div>}
            <FeatureLoadBoundary view={activeView} onBack={() => setActiveView('chats')}>
            {isTide && !TideLab && ['tide-profile','tide-studio'].includes(activeView) ? (
              <Suspense fallback={<SecondaryViewLoading label="正在打开空间" />}>
                <TideRooms key={user.uid + activeView} profile={activeView === 'tide-profile'} user={user}
                  onEdit={() => openPrefs('profile')} onHome={openHome} onLibrary={openLibraryTab}
                  onIdea={() => handleNewTask()}
                  apps={<AppsView user={user} reviewDrafts={appReviewDrafts} initialManageableOnly />}
                  skills={<SkillHubView qingjian user={user} installQueues={skillInstallQueues} skillHubUpdateSummary={skillHubUpdateSummary}
                    onRefreshSkillHubUpdateSummary={refreshSkillHubUpdateSummary} onStartPublicationRepair={startPublicationRepair} />}
                  vault={<PersonalWorkbenchApp tide embedded user={user} reviewDrafts={appReviewDrafts}
                    onResolveAgent={resolveAgentTopic} onOpenTopic={openPersonalHomeTopic} onOpenProfile={() => openPrefs('profile')} />}/>
              </Suspense>
            ) : tideSkills || (isTide && !TideLab && !realSpace && activeView === 'apps') ? (
              <Suspense fallback={<SecondaryViewLoading label="正在打开展厅" kind="apps" />}>
                <TideExhibition key={user.uid} uid={user.uid} tide={isTide ? tide : null} onIdea={idea => handleNewTask({idea})}
                  onApps={() => { setRealSpace(true); openLibraryTab('apps'); }}
                  onSkills={() => openLibraryTab('skillhub')}
                  guardNavigation={leaveSkills}
                  onGallery={next => {
                    if (gallerySkills) return navigateBrowserPath(next === 'all' ? '/qingjian/gallery?view=all' : '/qingjian/gallery');
                    setRealSpace(false);
                    openLibraryTab('apps');
                  }}
                  searchSlot={setLibraryHeaderControls}
                  skills={tideSkills ? (
                    <section className="cc-library-workspace qj-skill-market" aria-labelledby="qj-skills-tab"
                      onClickCapture={event => trackBetaOpsClick(event, 'skills')}>
                      {skillsPanel}
                    </section>
                  ) : null}/>
              </Suspense>
            ) : isTide && TideLab && !gallerySkills && !realSpace && ['apps','skillhub','tide-studio','tide-profile'].includes(activeView) ? (
              <Suspense fallback={<SecondaryViewLoading label="正在打开空间" />}>
                <TideLab key={user.uid + activeView + entry} view={activeView} onHome={openHome}
                  homeProps={{ user, tide, vault: <PersonalWorkbenchApp tide embedded key={user.uid} user={user} reviewDrafts={appReviewDrafts}
                    onResolveAgent={resolveAgentTopic} onOpenTopic={openPersonalHomeTopic} onOpenProfile={() => openPrefs('profile')} />, tideEntry: entry, onLibrary: openLibraryTab, onVault: openPersonalHome,
                    onIdea: idea => handleNewTask({idea}), onEdit: () => openPrefs('profile'),
                    onSettings: () => openPrefs('appearance'), onAccount: () => setShowRelayModal(true),
                    onTideEntry: value => { setEntry(value); openLibraryTab('apps'); } }}/>
                <div className="q-demo">本地示例
                  {['apps','skillhub'].includes(activeView) &&
                    <button onClick={() => setRealSpace(true)}>真实数据 ↗</button>}
                </div>
              </Suspense>
            ) : TablePreview && activeView === 'table-preview' ? (
              <Suspense fallback={<SecondaryViewLoading label="正在打开表格" />}><TablePreview /></Suspense>
            ) : activeView === 'personal-home' ? (
              <Suspense fallback={<SecondaryViewLoading label="正在打开工作台" kind="apps" />}>
                <PersonalWorkbenchApp tide={isTide} key={user.uid} user={user} reviewDrafts={appReviewDrafts}
                  guidedVisit={guidedPersonalHome}
                  onFinishGuide={() => {
                    setGuidedPersonalHome(false);
                    setActiveView('chats');
                  }}
                  onResolveAgent={resolveAgentTopic}
                  onOpenTopic={openPersonalHomeTopic}
                  onOpenProfile={() => setShowProfileEditor(true)}
                  onAddAssistant={() => window.dispatchEvent(new Event('cc:open-add-assistant'))} />
              </Suspense>
            ) : libraryOpen ? (
              <section className="cc-library-workspace" aria-labelledby="cc-library-title" onClickCapture={(event) => {
                const tab = event.target.closest?.('[role="tab"]')?.id;
                const surface = tab === 'cc-library-apps-tab' ? 'apps' : tab === 'cc-library-skills-tab' ? 'skills' : betaLibrarySurface;
                trackBetaOpsClick(event, surface);
              }}>
                <header className="cc-library-header" data-library-view={activeView}>
                  {libraryTourStep ? <div className="cc-first-visit-library-title">
                    <button type="button" className="cc-first-visit-trigger" aria-label="返回工作台" title="返回工作台" onClick={returnFromLibrary}><ArrowLeft size={18} aria-hidden="true" /></button>
                    <h1 id="cc-library-title">应用与能力</h1>
                  </div> : <h1 id="cc-library-title">{isTide ? '造物库' : '应用与能力'}</h1>}
                  <SlidingSegments value={activeView} className="cc-library-tabs" keyboardTabs role="tablist" aria-label="应用与能力">
                    <button ref={appsTabGuideRef} type="button" role="tab" id="cc-library-apps-tab" aria-controls="cc-library-apps-panel"
                      aria-selected={activeView === 'apps'} onClick={() => {
                        if (activeView === 'apps') return;
                        const openApps = () => {
                          if (libraryTourStep && libraryTourStep !== 'done') setLibraryTourStep('apps');
                          openLibraryTab('apps');
                        };
                        if (skillHubNavigateRef.current) skillHubNavigateRef.current(openApps);
                        else openApps();
                      }}>{isTide ? '造物' : '应用'}</button>
                    <button type="button" role="tab" id="cc-library-skills-tab" aria-controls="cc-library-skills-panel"
                      aria-selected={activeView === 'skillhub'} onClick={() => {
                        if (libraryTourStep === 'apps') setLibraryTourStep('catalogue');
                        if (activeView !== 'skillhub') openLibraryTab('skillhub');
                      }}>{isTide ? '技能库' : 'SkillHub'}</button>
                  </SlidingSegments>
                  {libraryTourStep === 'apps' && <AnchoredGuideLoupe anchorRef={appsTabGuideRef} step="library-apps"
                    description={activeView === 'apps' ? '创建或收到的应用会出现在这里。下一步去看看能力库。' : '「应用」里可以直接打开别人分享的工具。'}
                    onNext={() => {
                      if (activeView !== 'skillhub') openLibraryTab('skillhub');
                      setLibraryTourStep('catalogue');
                    }} onDismiss={() => setLibraryTourStep('done')} />}
                  <div className={activeView === 'apps' ? 'cc-library-actions-slot' : 'cc-library-agent-slot'}
                    ref={setLibraryHeaderControls} />
                </header>
                <div className="cc-library-panel" role="tabpanel" id="cc-library-apps-panel" aria-labelledby="cc-library-apps-tab"
                  hidden={activeView !== 'apps'} data-loading-region="">
                  {activeView === 'apps' && (
                    <Suspense fallback={<SecondaryViewLoading kind="apps" label="正在读取应用" />}>
                      <AppsView key={user?.uid} user={user} viewStateRef={appsViewStateRef} reviewDrafts={appReviewDrafts}
                        quickLaunch={quickLaunch} onConsumeQuickLaunch={setQuickLaunch}
                        headerControlsContainer={libraryHeaderControls} embedded />
                    </Suspense>
                  )}
                </div>
                {skillsPanel}
              </section>
            ) : !showOnboardingPreview && activeTopic ? (
              <MessagesView tide={isTide}
                key={composerDraftOwner || 'anonymous'}
                topBar={localAssistantBar}
                renderTopBar={renderLocalAssistantBar}
                wikiMemoryEnabled={Boolean(viewerUid && wikiMemoryViewer === viewerUid)}
                topic={activeTopic.topicId}
                topicName={activeTopic.name}
                user={user}
                isGroup={activeTopic.isGroup || (activeTopic.topicId && activeTopic.topicId.startsWith('grp_'))}
                groupId={activeTopic.groupId}
                topicAvatarUrl={activeTopic.avatar_url}
                onAgentModelChange={handleActiveAgentModelChange}
                onActiveAgentChange={handleActiveAgentChange}
                onDeviceGroupLoaded={handleDeviceGroupLoaded}
                onResolveAgentTopic={resolveAgentTopic}
                onActivateTopic={activateResolvedTopic}
                takeInitialAgentReply={takeInitialAgentReply}
                cloudArtifactsRequest={cloudArtifactsRequest}
                onCloudArtifactsRequestConsumed={consumeCloudArtifactsRequest}
                messageLocationRequest={messageLocationRequest}
                onBackToSearch={() => setSearchOpen(true)}
                composerDraftStore={composerDraftStoreRef.current}
                composerQueueStore={composerQueueStore}
                modelInfo={composerModel}
              />
            ) : (
              <div className={`v3-message-workspace${standaloneCloudArtifactsRequest ? ' has-preview' : ''}${standaloneCloudArtifactsRequest && standaloneCloudArtifactsExpanded ? ' cc-app-focus' : ''}`}>
                <div className="v3-chat-column">
                  {!isTide && localAssistantBar}
                  <NoActiveTask
                    completedTasks={completedTasks}
                    openTask={id => {
                      const index = shortcutsRef.current;
                      const task = index?.tasks.find(chat => chat.id === id);
                      if (task && index.uid === viewerUid) index.selectConversation(task);
                    }}
                    tide={theme === 'tide' && !showOnboardingPreview ? tide : null}
                    onOpenRelayAdmin={relayAdminAllowed ? openRelayAdmin : undefined}
                    key={taskDraft?.key || NEW_TASK_DRAFT_KEY}
                    referrals={referrals}
                    allowFirstVisitHint={!showAutomaticWorkspaceOnboarding && !showWorkspaceOnboardingReplay
                      && !showDesktopConnectModal && !showRelayModal && !(yearReviewEntry.enabled && showYearReviewModal) && !showProfileEditor && !showAccountSwitcher}
                    onOpenYearReview={yearReviewEntry.enabled ? () => setShowYearReviewModal(true) : undefined}
                    libraryGuideTarget={libraryGuideTarget}
                    personalHomeGuideTarget={personalHomeGuideTarget}
                    deviceGuideTarget={deviceGuideTarget}
                    setGuideEntry={setGuideEntry}
                    user={user}
                    initialAgent={draftAgent}
                    composerDraftStore={composerDraftStoreRef.current}
                    draftKey={NEW_TASK_DRAFT_KEY}
                    onSelectedAgentChange={handleEmptyTaskSelectedAgentChange}
                    onResolveAgentTopic={createDraftAgentTaskTopic}
                    onAcquireTaskTransition={acquireDraftTaskTransition}
                    onActivateTopic={activateResolvedTopic}
                    modelInfo={composerModel}
                  />
                </div>
                {standaloneCloudArtifactsRequest && (
                  <div className="v3-file-preview-shell">
                    <StandaloneCloudArtifactsPanel
                      key={standaloneCloudArtifactsRequest.requestId}
                      agentUid={standaloneCloudArtifactsRequest.agentUid}
                      topicId={standaloneCloudArtifactsRequest.topicId}
                      initialTab={standaloneCloudArtifactsRequest.initialTab}
                      initialApp={standaloneCloudArtifactsRequest.app}
                      tab={standaloneCloudArtifactsTab}
                      onTabChange={setStandaloneCloudArtifactsTab}
                      onClose={() => {
                        restoreStandaloneCloudArtifacts();
                        setStandaloneCloudArtifactsRequest(null);
                      }}
                      onOpenArtifact={openExternalArtifact}
                      onStartAnnotation={startStandaloneAnnotation}
                      onApplicationClosed={() => setStandaloneCloudArtifactsRequest((request) =>
                        request?.app ? { ...request, app: null } : request)}
                      workspaceFullscreen={standaloneCloudArtifactsExpanded}
                      onToggleWorkspaceFullscreen={toggleStandaloneCloudArtifacts}
                      onWorkspacePreviewChange={(active) => {
                        if (!active) restoreStandaloneCloudArtifacts();
                      }}
                    />
                  </div>
                )}
              </div>
            )}
            </FeatureLoadBoundary>
          </div>
          {relayAdminAllowed && relayAdminPath && (
            <LazyPanel label="用量管理" onFailure={() => setRelayAdminPath(null)} loading={<SecondaryViewLoading label="用量管理" />}>
              <RelayAdminPanel path={relayAdminPath} onClose={() => setRelayAdminPath(null)} />
            </LazyPanel>
          )}
          {serviceAgentsAllowed && serviceAgentsOpen && (
            <LazyPanel label="Agent 工具" onFailure={() => setServiceAgentsOpen(false)} loading={<SecondaryViewLoading label="Agent 工具" />}>
              <ServiceAgentsPanel onClose={() => setServiceAgentsOpen(false)} />
            </LazyPanel>
          )}
        </div>
      </div>

      <SearchOverlay
        key={user.uid}
        shortcuts={searchOpen ? quickActions({
          uid: user.uid, index: shortcutsRef.current, openApp: openRecentApp,
          newTask: () => handleNewTask(), openHome: openPersonalHome, switchAccount: openAccountSwitcher,
        }) : undefined}
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onSelectResult={handleSearchResultSelect}
      />

      {showProfileEditor && (
        <ProfileEditor tideStart={profileStart}
          returnFocusRef={profileTriggerRef}
          user={user}
          theme={theme}
          onThemeChange={selectTheme}
          liquidThemeAccess={liquidThemeAccess}
          onUnlockLiquidTheme={unlockLiquidTheme}
          onClose={() => setShowProfileEditor(false)}
          onSaved={handleUserUpdated}
          onOpenRelay={() => setShowRelayModal(true)}
          onOpenYearReview={yearReviewEntry.enabled ? () => setShowYearReviewModal(true) : undefined}
          onOpenFeedback={() => setShowFeedbackModal(true)}
          onOpenDownload={() => openDesktopModal('download')}
          onOpenDesktopConnect={() => openDesktopModal('connect')}
          onOpenOnboardingGuide={openWorkspaceOnboardingReplay}
          onOpenFeatureGuide={replayFeatureGuide}
          onOpenAgentManager={() => window.dispatchEvent(new Event('cc:open-agent-manager'))}
          onAddAssistant={() => window.dispatchEvent(new Event('cc:open-add-assistant'))}
          onSwitchAccount={openAccountSwitcher}
          accountPicker={accountPicker}
          onLogout={handleLogout}
        />
      )}

      {showAccountSwitcher && (
        <LazyPanel label="切换账号" onFailure={() => {
          setShowAccountSwitcher(false);
          profileTriggerRef.current?.focus({ preventScroll: true });
        }}>
          <AccountSwitcher key={user.uid} user={user} returnFocusRef={profileTriggerRef}
            initialLogin={showAccountSwitcher.initialLogin}
            onClose={() => setShowAccountSwitcher(false)} beforeSwitch={beforeAccountSwitch} />
        </LazyPanel>
      )}

      <ReferralDialogHost state={referrals} returnFocusRef={referralsTriggerRef} />

      {showFeedbackModal && (
        <FeedbackModal user={user} returnFocusRef={profileTriggerRef} onClose={() => setShowFeedbackModal(false)} />
      )}

      {showDesktopConnectModal && (
        <DesktopConnectModal
          guidedVisit={guidedDeviceVisit}
          returnFocusRef={profileTriggerRef}
          userId={user.uid}
          onClose={closeDesktopConnectModal}
          onConnected={desktopModalMode === 'computers' ? () => window.dispatchEvent(new Event('cc:devices-changed')) : handleDesktopConnected}
          initialMode={desktopModalMode === 'computers' && groupDeviceSharing ? 'group-devices' : desktopModalMode}
          topicId={desktopModalMode === 'computers' ? activeTopicId : ''}
          draftDeviceId={draftDeviceId}
          onDraftDeviceChange={desktopModalMode === 'computers' && !activeTopicId ? handleDraftDeviceChange : undefined}
          activeAgent={desktopModalMode === 'computers' ? deviceAgent : null}
        />
      )}

      {showAutomaticWorkspaceOnboarding && (
        <LazyPanel onFailure={() => setWorkspaceOnboardingDismissedInSession(true)}>
          <WorkspaceOnboardingCard
            userId={user.uid}
            visible
            checkTrial
            hasOwnAssistant={draftAgent?.relation === 'owner' || draftAgent?.is_owner}
            onDismiss={dismissAutomaticWorkspaceOnboarding}
            onChoosePlan={() => { setOpenRelayPlanChooser(true); setShowRelayModal(true); }}
            secondaryModalOpen={showDesktopConnectModal || showRelayModal || (yearReviewEntry.enabled && showYearReviewModal)}
          />
        </LazyPanel>
      )}

      {showWorkspaceOnboardingReplay && (
        <LazyPanel label="新手引导" onFailure={() => setShowWorkspaceOnboardingReplay(false)}>
          <WorkspaceOnboardingCard
            userId={user.uid}
            visible
            onDismiss={() => {
              setWorkspaceOnboardingDismissedInSession(true);
              setShowWorkspaceOnboardingReplay(false);
            }}
            onChoosePlan={() => { setOpenRelayPlanChooser(true); setShowRelayModal(true); }}
            secondaryModalOpen={showDesktopConnectModal || showRelayModal || (yearReviewEntry.enabled && showYearReviewModal)}
          />
        </LazyPanel>
      )}

      {showRelayModal && (
        <RelayAccessModal visuals={isTide ? visuals : undefined} tide={isTide}
          returnFocusRef={profileTriggerRef}
          initialPlanChooserOpen={openRelayPlanChooser}
          initialPlanSlug={requestedOpen === 'relay' && !relayLinkHandled ? new URLSearchParams(search).get('plan') || '' : ''}
          onClose={closeRelayModal}
        />
      )}

      {yearReviewEntry.enabled && showYearReviewModal && (
        <LazyPanel label="年度工作总结" onFailure={closeYearReviewModal}>
          <YearReviewModal
            returnFocusRef={profileTriggerRef}
            onClose={closeYearReviewModal}
            onStartTask={() => {
              setActiveTopic(null);
              setActiveView(TABS.CHATS);
            }}
          />
        </LazyPanel>
      )}

      {managedGroup?.groupId && (
        <LazyPanel label="群设置" onFailure={() => setManagedGroup(null)} loading={<SecondaryViewLoading label="群设置" />}>
          <GroupSettings
            groupId={managedGroup.groupId}
            currentUser={user}
            onClose={() => setManagedGroup(null)}
            onSaved={(updatedGroup) => {
              if (updatedGroup) {
                handleTopicUpdated({
                  topicId: managedGroup.topicId,
                  name: updatedGroup.name,
                  avatar_url: updatedGroup.avatar_url,
                });
              } else {
                setActiveTopic((current) => (
                  current?.topicId === managedGroup.topicId ? null : current
                ));
              }
              window.dispatchEvent(new Event('cc:data-changed'));
            }}
          />
        </LazyPanel>
      )}

    </div>
  );
}

// Updating an inherited property on <html> recalculates the entire transcript
// and sidebar whenever the top bar mounts or the split view changes width.
function setNotificationPosition(property, value) {
  for (const host of document.querySelectorAll('.cc-toast-viewport, .cc-pwa-status')) {
    host.style.setProperty(property, value);
  }
}

export function LocalAssistantBar({ tide = false, summaryState, onSummarize, agentModelState, activeAgent, deviceAgent = activeAgent, deviceButtonRef, currentModelName, onDownload, onOpenCloudArtifacts, topicId = '', groupDeviceSharing = false, onManageGroup, title, onRenameTitle, relayAdminAllowed = false, onOpenRelayAdmin, onOpenServiceAgents, mobileModelInfo = null, onNewTask, conversationActions = null, journey }) {
  const DeviceIcon = groupDeviceSharing ? ShieldCheck : Laptop;
  const deviceLabel = groupDeviceSharing ? '设备与授权' : '电脑';
  const showDeviceTrigger = !topicId || groupDeviceSharing || Boolean(deviceAgent?.uid || deviceAgent?.id);
  const barRef = useRef(null);
  const mobileActionsRef = useRef(null);
  const mobileActionsTriggerRef = useRef(null);
  const [mobileActionsOpen, setMobileActionsOpen] = useState(false);

  useEffect(() => {
    const bar = barRef.current;
    if (!bar) return undefined;

    const syncToastAnchor = () => {
      const bounds = bar.getBoundingClientRect();
      setNotificationPosition('--cc-toast-anchor-x', `${bounds.left + bounds.width / 2}px`);
    };

    syncToastAnchor();
    const observer = typeof ResizeObserver === 'function'
      ? new ResizeObserver(syncToastAnchor)
      : null;
    observer?.observe(bar);
    window.addEventListener('resize', syncToastAnchor);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', syncToastAnchor);
      setNotificationPosition('--cc-toast-anchor-x', '');
    };
  }, []);

  useEffect(() => {
    if (!mobileActionsOpen) return undefined;

    mobileActionsRef.current
      ?.querySelector('[role="menuitem"]:not(:disabled)')
      ?.focus({ preventScroll: true });

    const closeOnOutsidePointer = (event) => {
      const root = mobileActionsRef.current;
      if (!root) return;
      const eventPath = typeof event.composedPath === 'function' ? event.composedPath() : [];
      if (!eventPath.includes(root) && !root.contains(event.target)) setMobileActionsOpen(false);
    };
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') {
        setMobileActionsOpen(false);
        mobileActionsTriggerRef.current?.focus({ preventScroll: true });
      }
    };
    document.addEventListener('pointerdown', closeOnOutsidePointer);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsidePointer);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [mobileActionsOpen]);

  const closeMobileActions = () => setMobileActionsOpen(false);
  const handleMobileActionsKeyDown = (event) => {
    const items = Array.from(
      mobileActionsRef.current?.querySelectorAll('[role="menuitem"]:not(:disabled)') || [],
    );
    if (items.length === 0) return;

    if (event.key === 'Tab') {
      closeMobileActions();
      return;
    }

    const currentIndex = items.indexOf(document.activeElement);
    let nextIndex = currentIndex;
    if (event.key === 'ArrowDown') nextIndex = (currentIndex + 1 + items.length) % items.length;
    else if (event.key === 'ArrowUp') nextIndex = (currentIndex - 1 + items.length) % items.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = items.length - 1;
    else return;

    event.preventDefault();
    items[nextIndex]?.focus({ preventScroll: true });
  };

  return (
    <header ref={barRef} className="v3-local-assistant-bar">
      {!tide && <div className="v3-model-select">
        <BotModelSelector
          currentModelName={currentModelName}
          agentModelState={agentModelState}
          activeAgent={activeAgent}
          topicId={topicId}
        />
      </div>}
      {!tide && journey ? <div className="v3-shell-title cc-task-journey" role="group" aria-label="任务历史导航">
        {journey.back}
        <EditableConversationTitle inline title={title} editable={Boolean(onRenameTitle)} onSave={onRenameTitle} />
        {journey.forward}
      </div> : <EditableConversationTitle title={title} editable={Boolean(onRenameTitle)} onSave={onRenameTitle} />}
      {tide && <div className="q-task-actions">
        {conversationActions}
        {onSummarize && <button type="button" className="q-summarize" data-state={summaryState}
          aria-label="根据对话生成任务名" title={summaryState === 'busy' ? '正在总结…' : '根据对话生成任务名'}
          disabled={summaryState === 'busy'} onClick={onSummarize}><TitleSparkle size={15}/></button>}
        {relayAdminAllowed && <RelayAdminButton className="q-usage" onClick={onOpenRelayAdmin} />}
      </div>}
      {!tide && mobileModelInfo && (
        <div
          className="v3-mobile-model-info"
          title={mobileModelInfo.title || undefined}
          aria-label={`${mobileModelInfo.model || '模型'}${mobileModelInfo.quota ? `，${mobileModelInfo.quota}` : ''}`}
        >
          <span className="v3-mobile-model-name">{mobileModelInfo.model || '模型未知'}</span>
          {mobileModelInfo.quota && <span className={`v3-mobile-model-quota${mobileModelInfo.tone ? ` ${mobileModelInfo.tone}` : ''}`}>{mobileModelInfo.quota}</span>}
        </div>
      )}
      {!tide && <div className="v3-shell-actions">
        {onManageGroup && (
          <button type="button" className="v3-action-btn v3-shell-action-desktop cc-collaboration-trigger"
            aria-label="协作管理" title="协作管理" aria-haspopup="dialog" onClick={onManageGroup}>
            <Users size={16} aria-hidden="true" />
          </button>
        )}
        {showDeviceTrigger && (
          <button ref={deviceButtonRef} type="button" className="v3-action-btn cc-device-trigger" onClick={onDownload}
            aria-haspopup="dialog" aria-label={deviceLabel} title={deviceLabel}>
            <DeviceIcon size={16} aria-hidden="true" />
          </button>
        )}
        {conversationActions}
        {onOpenServiceAgents && (
          <button type="button" className="v3-action-btn v3-shell-action-desktop" onClick={onOpenServiceAgents} aria-label="Agent 工具" title="Agent 工具（定制 Agent 工具集）">
            <Package size={17} />
          </button>
        )}
        {relayAdminAllowed && <RelayAdminButton className="v3-action-btn v3-shell-action-desktop" onClick={onOpenRelayAdmin} />}
        <ArtifactQuickPicker
          className="v3-action-btn v3-cloud-action v3-shell-action-desktop"
          agentUid={activeAgent?.uid || activeAgent?.id}
          topicId={topicId}
          onSelect={onOpenCloudArtifacts}
        />
        <div ref={mobileActionsRef} className="v3-mobile-actions">
          <button
            ref={mobileActionsTriggerRef}
            type="button"
            className="v3-action-btn v3-mobile-actions-trigger"
            aria-label="更多操作"
            aria-haspopup="menu"
            aria-expanded={mobileActionsOpen}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => setMobileActionsOpen((open) => !open)}
          >
            <MoreHorizontal size={18} aria-hidden="true" />
          </button>
          {mobileActionsOpen && (
            <div
              className="v3-mobile-actions-menu"
              role="menu"
              aria-label="更多操作"
              onKeyDown={handleMobileActionsKeyDown}
            >
              <button type="button" role="menuitem" aria-label="新建任务" onClick={() => { closeMobileActions(); onNewTask?.(); }}>
                <Plus size={16} aria-hidden="true" />
                <span>新建任务</span>
              </button>
              {onManageGroup && (
                <button type="button" role="menuitem" aria-label="协作管理" onClick={() => { closeMobileActions(); onManageGroup(); }}>
                  <Users size={16} aria-hidden="true" />
                  <span>协作管理</span>
                </button>
              )}
              {onOpenServiceAgents && (
                <button type="button" role="menuitem" aria-label="Agent 工具" onClick={() => { closeMobileActions(); onOpenServiceAgents?.(); }}>
                  <Package size={16} aria-hidden="true" />
                  <span>Agent 工具</span>
                </button>
              )}
              {relayAdminAllowed && (
                <button type="button" role="menuitem" aria-label="模型用量" onClick={() => { closeMobileActions(); onOpenRelayAdmin?.(); }}>
                  <Settings2 size={16} aria-hidden="true" />
                  <span>模型用量</span>
                </button>
              )}
              <ArtifactQuickPicker mobile agentUid={activeAgent?.uid || activeAgent?.id} topicId={topicId}
                onSelect={onOpenCloudArtifacts} onChoose={closeMobileActions} />
            </div>
          )}
        </div>
      </div>}
    </header>
  );
}

export { canOpenCloudArtifacts, describeModelApplyError, describeModelConfigRequestError, resolveDisplayedActiveAgent };

function canOpenCloudArtifacts(activeTopic, activeAgent) {
  const agentUID = Number(activeAgent?.uid || activeAgent?.id || 0);
  return Boolean(activeTopic?.topicId) || agentUID > 0;
}

function resolveDisplayedActiveAgent(
  activeTopicId,
  activeAgentState,
  taskDraft,
  emptyTaskSelectedAgent,
  persistedTaskAgent,
) {
  if (activeTopicId) {
    return activeAgentState?.topicId === activeTopicId ? activeAgentState.agent : null;
  }

  const draftAgent = taskDraft ? taskDraft.agent : emptyTaskSelectedAgent || persistedTaskAgent;
  const uid = Number(draftAgent?.uid || draftAgent?.id || 0);
  if (uid <= 0) return null;

  const isOwner = draftAgent?.isOwner === true
    || draftAgent?.is_owner === true
    || draftAgent?.relation === 'owner';
  return {
    ...draftAgent,
    uid,
    isOwner,
    relation: isOwner ? 'owner' : (draftAgent?.relation || 'friend'),
  };
}

function firstVisitGreeting(user, agent) {
  const hour = new Date().getHours();
  const hello = hour < 5 || hour >= 18 ? '晚上好' : hour < 11 ? '早上好' : hour < 14 ? '中午好' : '下午好';
  return `${user.display_name ? user.display_name + '，' : ''}${hello}！我是${taskAgentName(agent)}。`;
}

// Only the dialog and the first-visit hint depend on this flag. Toggling
// it should not render the whole history list and the active conversation.
function createReferralDialogState() {
  let visible = false;
  const listeners = new Set();
  const set = value => {
    if (value === visible) return;
    visible = value;
    listeners.forEach(notify => notify());
  };
  return {
    subscribe(notify) {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    snapshot: () => visible,
    open: () => set(true),
    close: () => set(false),
  };
}

function ReferralDialogHost({ state, returnFocusRef }) {
  const open = useSyncExternalStore(state.subscribe, state.snapshot);
  return open ? <UserReferralsDialog returnFocusRef={returnFocusRef} onClose={state.close} /> : null;
}

function NoActiveTask({
  completedTasks, openTask,
  tide,
  onOpenRelayAdmin,
  user,
  allowFirstVisitHint,
  referrals,
  libraryGuideTarget,
  personalHomeGuideTarget,
  deviceGuideTarget,
  setGuideEntry,
  initialAgent,
  composerDraftStore,
  draftKey,
  onSelectedAgentChange,
  onResolveAgentTopic,
  onAcquireTaskTransition,
  onActivateTopic,
  onOpenYearReview,
  modelInfo = null,
}) {
  const referralOpen = useSyncExternalStore(referrals.subscribe, referrals.snapshot);
  const guideProgress = !tide && readStorageValue(firstVisitTourStorageKey(user.uid));
  return (
    <main className="cc-empty-task">
      {tide && <TideSky scene={tide[0]} onChange={tide[1]} onOpenRelayAdmin={onOpenRelayAdmin} />}
      <div className="cc-empty-task-inner">
        <EmptyTaskComposer
          tide={Boolean(tide)}
          userId={user?.uid}
          heading={tide ? <TideGreeting api={api} agent={initialAgent} openTask={openTask} completedTasks={completedTasks} user={user} scene={tide[0]} /> : <h1>{guideProgress && initialAgent?.first_task_started === false ? firstVisitGreeting(user, initialAgent) : formatEmptyTaskGreeting(user)}</h1>}
          placeholder={tide ? '有什么想法，和我聊聊…' : guideProgress ? '说说你想做什么' : undefined}
          initialAgent={initialAgent}
          composerDraftStore={composerDraftStore}
          draftKey={draftKey}
          onSelectedAgentChange={onSelectedAgentChange}
          onResolveAgentTopic={onResolveAgentTopic}
          onAcquireTaskTransition={onAcquireTaskTransition}
          onActivateTopic={onActivateTopic}
          modelInfo={modelInfo}
        />
        {!tide && (!guideProgress || guideProgress === 'seen' || initialAgent?.first_task_started === true) && onOpenYearReview && user?.uid && user.uid !== 'theme-preview' && (
          <LazyPanel>
            <YearReviewInvitation userId={user.uid} onOpen={onOpenYearReview} />
          </LazyPanel>
        )}
        {guideProgress &&
          <LazyPanel><FirstVisitSettings key={user.uid} agent={initialAgent} userId={user.uid}
            allowHint={allowFirstVisitHint && !referralOpen} libraryGuideTarget={libraryGuideTarget} deviceGuideTarget={deviceGuideTarget} setGuideEntry={setGuideEntry}
            personalHomeGuideTarget={personalHomeGuideTarget}
            onUseExample={prompt => {
              if (readComposerInputDraft(composerDraftStore, draftKey)) return;
              writeComposerInputDraft(composerDraftStore, draftKey, prompt);
              persistComposerDraftStore(composerDraftStore);
            }} /></LazyPanel>}
      </div>
    </main>
  );
}

function SidebarContent({
  shortcutsRef,
  onCompletedCount,
  tide,
  dialogReturnFocusRef,
  unsentTopics,
  activeTopic,
  onSelectTopic,
  onOpenSearch,
  additionalSidebarTools,
  onStartAgentTask,
  onNewTask,
  onOpenSkillHub,
  onOpenCloudArtifacts,
  newTaskRequest,
  user,
  onlineUsers,
  compact,
  onManageGroup,
}) {
  return (
    <ChatListView
      shortcutsRef={shortcutsRef}
      onCompletedCount={onCompletedCount}
      tide={tide}
      dialogReturnFocusRef={dialogReturnFocusRef}
      unsentTopics={unsentTopics}
      activeTopic={activeTopic}
      onSelectTopic={onSelectTopic}
      onOpenSearch={onOpenSearch}
      additionalSidebarTools={additionalSidebarTools}
      onStartAgentTask={onStartAgentTask}
      onNewTask={onNewTask}
      onOpenSkillHub={onOpenSkillHub}
      onOpenCloudArtifacts={onOpenCloudArtifacts}
      newTaskRequest={newTaskRequest}
      user={user}
      onlineUsers={onlineUsers}
      compact={compact}
      onManageGroup={onManageGroup}
    />
  );
}

export function LibrarySidebarButton({ active, onClick, updateCount = 0, buttonRef, trigger }) {
  const updateLabel = updateCount > 0 ? `${updateCount} 项更新待处理` : '';
  return (
    <button
      type="button"
      className={`cc-sidebar-primary cc-sidebar-skillhub-entry${active ? ' active' : ''}`}
      ref={buttonRef}
      {...trigger}
      onClick={() => onClick?.(updateCount > 0)}
      aria-label={updateLabel ? `打开应用与能力，SkillHub ${updateLabel}` : '打开应用与能力'}
      aria-current={active ? 'page' : undefined}
      title={updateLabel ? `应用与能力 · SkillHub ${updateLabel}` : '应用与能力'}
    >
      <AppsGrid size={17} aria-hidden="true" />
      <span>应用与能力</span>
      {updateLabel && <span className="cc-skillhub-sidebar-update-badge" aria-hidden="true">{updateCount}</span>}
    </button>
  );
}

export function ProfilePopover({ compact = false, popoverRef, children, onLogout }) {
  if (typeof document === 'undefined') return null;
  return createPortal(
    <div
      className={`v3-profile-popover${compact ? ' is-compact' : ''}`}
      ref={popoverRef}
      role="menu"
      aria-label="账号菜单"
    >
      {children}
      {onLogout && (
        <button
          type="button"
          className="v3-popover-item danger"
          role="menuitem"
          title="退出登录"
          aria-label="退出登录"
          onClick={onLogout}
        >
          <LogOut size={16} strokeWidth={1.8} style={{ marginRight: 10 }} /> 退出登录
        </button>
      )}
    </div>,
    document.body,
  );
}

function ProfileFooter({ user, wsStatus, popoverOpen, directSettings = false, onTogglePopover, triggerRef }) {
  const connected = wsStatus === 'connected';
  const reconnecting = wsStatus === 'connecting' || wsStatus === 'reconnecting';
  const statusClass = connected ? 'online' : reconnecting ? 'reconnecting' : 'offline';
  const statusLabel = connected ? '在线' : wsStatus === 'connecting' ? '连接中' : reconnecting ? '重新连接中' : '离线';
  const displayName = user.display_name || user.username;
  return (
    <button
      type="button"
      className="v3-profile-footer"
      ref={triggerRef}
      onClick={onTogglePopover}
      aria-label={`${displayName}，${directSettings ? '打开设置' : '打开个人菜单'}`}
      aria-expanded={popoverOpen}
    >
      <Avatar name={displayName} src={user.avatar_url} size={32} identityFallback className="v3-profile-avatar" />
      <div className="v3-profile-info">
        <div className="v3-profile-name">{displayName}</div>
        <div className="v3-profile-roles">
           <span className={`v3-status-dot ${statusClass}`} style={{marginLeft: 0, marginRight: 6}}></span>
           {statusLabel}
        </div>
      </div>
      <div className="v3-profile-settings">
        <Settings size={18} />
      </div>
    </button>
  );
}

function parseUid(uidStr) {
  if (!uidStr) return 0;
  if (uidStr.startsWith('usr')) {
    return parseInt(uidStr.slice(3), 10) || 0;
  }
  return parseInt(uidStr, 10) || 0;
}

function taskDraftTitle(taskDraft) {
  const agent = taskDraft?.agent;
  const agentName = agent?.display_name || agent?.username || '';
  const projectName = String(taskDraft?.projectName || '').trim();
  if (agentName && projectName) return `新任务 · ${agentName} · ${projectName}`;
  return agentName ? `新任务 · ${agentName}` : '新任务';
}

function openExternalArtifact(resource) {
  const url = resolveMediaURL(String(resource?.url || '').trim());
  if (!url) return;
  window.open(url, '_blank', 'noopener,noreferrer');
}

function buildAgentTaskName(agent, draft = {}) {
  const instruction = String(draft.text || '').replace(/\s+/g, ' ').trim();
  if (instruction) return truncateTaskName(instruction);

  const attachments = Array.isArray(draft.attachments) ? draft.attachments : [];
  const agentName = agent?.display_name || agent?.username || 'Agent';
  if (attachments.length === 1) {
    const attachmentName = String(attachments[0]?.name || '').trim();
    if (attachmentName) return truncateTaskName(`${agentName} · ${attachmentName}`);
  }
  if (attachments.length > 1) return truncateTaskName(`${agentName} · ${attachments.length} 个附件`);
  return truncateTaskName(`${agentName} 新任务`);
}

function truncateTaskName(value, maxLength = 36) {
  const characters = Array.from(String(value || '').trim());
  if (characters.length <= maxLength) return characters.join('');
  return `${characters.slice(0, maxLength).join('')}…`;
}
