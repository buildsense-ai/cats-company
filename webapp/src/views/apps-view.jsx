import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import SlidingSegments from '../widgets/sliding-segments';
import ToolbarSearch from '../widgets/toolbar-search';
import LibraryFilter, { LibraryFilterSelect } from '../widgets/library-filter';
import {
  Check,
  Pencil,
  Share2,
} from 'lucide-react';
import { AppsGrid, AssistantBadge, ExternalLink, MoreHorizontal, RefreshCw, Star, X } from '../widgets/desktop-icons';
import { api } from '../api';
import { catalogSources, loadAppCatalogs, loadAppRoster } from './app-catalogs';
import { appKey, useAppFavorites } from './app-favorites';
import { rememberApp } from '../utils/recent-apps';
import { gatewayApplicationShareURL } from '../artifact-preview-coordinator';
import CustomSelect from '../widgets/custom-select';
import { useDetachSessionConfirm } from '../widgets/detach-session-confirm';
import AppMetadataEditor from '../widgets/app-metadata-editor';
import ArtifactAnnotationPermissions from '../widgets/artifact-annotation-permissions';
import ArtifactReviewViewer from './artifact-review-viewer';
import LoadingState from '../widgets/loading-state';
import '../css/apps-view.css';
import '../css/skillhub-view.css';

const APPS_UPDATED_AT_FORMATTER = typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function'
  ? new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit' })
  : null;

function formatUpdatedAt(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return APPS_UPDATED_AT_FORMATTER
    ? APPS_UPDATED_AT_FORMATTER.format(date)
    : date.toLocaleDateString();
}

function agentUID(agent) {
  return String(agent?.uid || agent?.id || '').trim();
}

function agentTitle(agent) {
  return String(agent?.display_name || agent?.displayName || agent?.username || `Agent ${agentUID(agent)}`).trim();
}

function agentOptionLabel(agent) {
  return `${agentTitle(agent)}${agent?.relation === 'friend' ? '（好友）' : ''}`;
}

function appTitle(app) {
  return String(app?.title || app?.name || app?.id || '未命名应用').trim();
}

function appSubtitle(app, agent) {
  const value = app?.subtitle || app?.owner_name || app?.organization;
  return String(value || agentTitle(agent)).trim();
}

function appDescription(app) {
  return String(app?.description || '在线打开共享的 HTML 文件，保留原应用的交互体验。').trim();
}

function appTags(app) {
  const tags = Array.isArray(app?.tags)
    ? app.tags.map((tag) => String(tag || '').trim()).filter(Boolean)
    : [];
  if (tags.length > 0) return tags.slice(0, 3);
  return ['HTML', '共享', '在线打开'];
}

function appIconURL(app) {
  return String(app?.icon_url || app?.avatar_url || app?.image_url || '').trim();
}

function normalizeApps(result) {
  if (Array.isArray(result)) return result;
  return Array.isArray(result?.apps) ? result.apps : [];
}

const NEW_APPLICATION_HOSTS = new Set(['artifact.catsco.cc', 'artifact.catsco.cn']);
const APP_ID_PATTERN = /^[a-z][a-z0-9_-]{0,47}$/;

function validAppId(value) {
  const id = String(value || '').trim();
  return APP_ID_PATTERN.test(id) ? id : '';
}

function readHistoryAppId(userUID) {
  if (!userUID) return '';
  const entry = window.history?.state?.ccView;
  if (!entry || entry.view !== 'apps' || String(entry.uid ?? '') !== userUID) return '';
  return validAppId(entry.app);
}

function ownsAppsHistory(userUID) {
  if (!userUID || !window.history) return false;
  const entry = window.history.state?.ccView;
  if (entry && typeof entry === 'object') {
    return entry.view === 'apps' && String(entry.uid ?? '') === userUID;
  }
  return new URLSearchParams(window.location.search).get('view') === 'apps';
}

// Persist only the application ID (never short-lived launch URLs or codes) on
// the browser's current tab history entry when this page owns the workspace
// route, so F5 reloads and Back/Forward keep the active Artifact while sidebar
// tab switches naturally clear it.
function writeHistoryAppId(user, appId) {
  const userUID = String(user?.uid || '');
  if (!ownsAppsHistory(userUID)) return;
  const current = window.history.state;
  const state = current && typeof current === 'object' ? current : {};
  const existingView = state.ccView && typeof state.ccView === 'object'
    && String(state.ccView.uid ?? '') === userUID
    ? state.ccView
    : { uid: user?.uid, view: 'apps' };
  try {
    if (appId) {
      const next = { ...state, ccView: { ...existingView, uid: user?.uid, view: 'apps', app: appId } };
      if (existingView.app === appId) window.history.replaceState(next, '');
      else window.history.pushState(next, '');
    } else if (state.ccView?.app) {
      const { app: _removed, ...restView } = existingView;
      window.history.replaceState({ ...state, ccView: { ...restView, uid: user?.uid, view: 'apps' } }, '');
    }
  } catch {
    // Embedded browsers may disable history state updates; local state still works.
  }
}

// The sidebar Applications page is the new shared gateway catalog. Older
// platform Artifact URLs may still be returned by a mixed Agent roster, but
// they belong in the legacy cloud-artifact panel and must not appear here.
export function isNewApplication(app) {
  const urls = [app?.url, ...(Array.isArray(app?.urls) ? app.urls : [])];
  return urls.some((value) => {
    try {
      return NEW_APPLICATION_HOSTS.has(new URL(String(value || '')).hostname.toLowerCase());
    } catch {
      return false;
    }
  });
}

function isLegacyApplicationCatalogUnavailable(error) {
  return error?.data?.error !== 'agent_forbidden' && [404, 405, 501].includes(Number(error?.status));
}

export function normalizeAccessibleAgents(response, userUID) {
  const agents = Array.isArray(response) ? response : (response?.agents || response?.bots || []);
  return agents
    .filter((agent) => {
      const uid = agentUID(agent);
      if (!uid) return false;
      if (agent?.relation === 'owner' || agent?.relation === 'friend') return true;
      if (agent?.is_owner !== undefined) return Boolean(agent.is_owner);
      const ownerUID = Number(agent?.owner_id || agent?.owner_uid || 0);
      return ownerUID > 0 && ownerUID === Number(userUID);
    })
    .map((agent) => ({
      ...agent,
      uid: agentUID(agent),
      relation: agent?.relation === 'friend' ? 'friend' : 'owner',
    }));
}

function appTimestamp(app) {
  return Date.parse(app?.updated_at) || Date.parse(app?.created_at) || 0;
}

function AppCard({ app, agent, openingID, showOpeningStatus, onOpen, onOpenWindow, onEdit, onPermissions, favorite, onToggleFavorite }) {
  const id = String(app?.id || app?.url || appTitle(app));
  const title = appTitle(app);
  const iconURL = appIconURL(app) || String(agent?.avatar_url || '').trim();
  const updatedAt = formatUpdatedAt(app?.updated_at || app?.created_at);
  // The share button copies the gateway address, which normally opens for any
  // recipient. A private application asks for its owner on every request, so the
  // same link only works for the person who copied it.
  const privateApp = app?.visibility === 'private';
  const [shared, setShared] = useState(false);
  const [manualURL, setManualURL] = useState(null);
  const shareButton = useRef(null);
  const copyAttempt = useRef(0);
  useEffect(() => {
    if (!shared) return undefined;
    const timer = window.setTimeout(() => setShared(false), 1500);
    return () => window.clearTimeout(timer);
  }, [shared]);

  const closeShare = () => {
    copyAttempt.current++;
    setManualURL(null);
    shareButton.current?.focus({ preventScroll: true });
  };
  const shareApp = async () => {
    const attempt = ++copyAttempt.current;
    // Both clipboard and manual copy use only the catalogue's gateway address.
    const url = gatewayApplicationShareURL(app);
    setShared(false);
    if (!url) {
      setManualURL('');
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      if (attempt !== copyAttempt.current) return;
      if (manualURL !== null) closeShare();
      setShared(true);
    } catch {
      if (attempt === copyAttempt.current) setManualURL(url);
    }
  };
  return (
    <article data-app-id={id} className={`cc-app-card${app.can_manage === true ? ' is-manageable' : ''}`} key={id}>
      <button type="button" className="cc-app-card-button" onClick={() => onOpen(app)} disabled={!app?.id || openingID === String(app.id)} aria-label={`打开应用 ${title}`}>
        <div className="cc-app-card-heading">
          <span className="cc-app-card-avatar" aria-hidden="true">
            {iconURL ? <img src={iconURL} alt="" /> : <AppsGrid size={22} strokeWidth={1.8} />}
          </span>
          <span className="cc-app-card-heading-copy">
            <strong>{title}</strong>
            <span>{!app.id ? '应用编号缺失，请刷新列表' : appSubtitle(app, agent)}</span>
          </span>
        </div>
        <p className="cc-app-card-description">{appDescription(app)}</p>
        <span className="cc-app-card-footer">
          {updatedAt && <span className="cc-app-card-updated">更新于 {updatedAt}</span>}
        </span>
        {showOpeningStatus && openingID === String(app?.id || '') && <span className="cc-app-card-loading" role="status">正在打开…</span>}
      </button>
      <div className="cc-app-card-actions">
        <button type="button" className="cc-app-card-favorite" aria-pressed={favorite} onClick={() => onToggleFavorite(app)} aria-label={`${favorite ? '取消收藏' : '收藏'} ${title}`} title={favorite ? '取消收藏' : '收藏'}>
          <Star size={16} fill={favorite ? 'currentColor' : 'none'} aria-hidden="true" />
        </button>
        <button type="button" className="cc-app-card-external" onClick={() => onOpenWindow(app)} disabled={!app.id || Boolean(openingID)} aria-label={`在新页面打开 ${title}`} title="新页面打开">
          <ExternalLink size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="cc-app-card-external"
          ref={shareButton}
          onClick={shareApp}
          onBlur={() => { copyAttempt.current++; }}
          aria-label={shared ? `已复制 ${title} 的分享链接` : `复制 ${title} 的分享链接`}
          title={shared
            ? (privateApp ? '已复制（私有应用，只有你自己能打开）' : '已复制（对方无需账号即可打开）')
            : (privateApp ? '复制分享链接（私有应用，只有你自己能打开）' : '复制分享链接（对方无需账号即可打开）')}
        >
          {shared ? <Check size={16} aria-hidden="true" /> : <Share2 size={16} aria-hidden="true" />}
        </button>
      </div>
      {manualURL !== null && (
        <div className="cc-app-card-share" onMouseDown={event => {
          // Keep the link selected while clicking retry, including on Safari.
          if (event.target.tagName !== 'INPUT') event.preventDefault();
        }} onKeyDown={event => {
          if (event.key !== 'Escape') return;
          event.stopPropagation();
          closeShare();
        }} onBlur={event => {
          if (event.currentTarget.contains(event.relatedTarget)) return;
          copyAttempt.current++;
          setManualURL(null);
        }}>
          <span role="alert">{manualURL ? '复制失败，可手动复制' : '暂无可分享的链接'}</span>
          <button type="button" aria-label="关闭分享提示" autoFocus={!manualURL} onClick={closeShare}>
            <X size={15} aria-hidden="true" />
          </button>
          {manualURL && <>
            <input aria-label={`${title} 的分享链接`} value={manualURL} readOnly autoFocus
              onFocus={event => event.currentTarget.select()} />
            <button type="button" onClick={shareApp}>重试复制</button>
          </>}
        </div>
      )}
      {(app.can_manage === true || app.can_manage_annotations === true) && (
        <details className="cc-app-card-menu" onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
        }} onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.currentTarget.open = false;
            event.currentTarget.querySelector('summary').focus();
          }
        }}>
          <summary aria-label={`管理应用 ${title}`} title="管理应用"><MoreHorizontal size={18} aria-hidden="true" /></summary>
          <div className="cc-app-card-menu-items">
            {app.can_manage === true && <button type="button" onClick={(event) => {
              const menu = event.currentTarget.closest('details');
              menu.open = false;
              menu.querySelector('summary').focus();
              onEdit(app);
            }}><Pencil size={15} aria-hidden="true" />编辑信息</button>}
            {app.can_manage_annotations === true && <button type="button" onClick={(event) => {
              const menu = event.currentTarget.closest('details');
              menu.open = false;
              menu.querySelector('summary').focus();
              onPermissions(app);
            }}><Pencil size={15} aria-hidden="true" />批注权限</button>}
          </div>
        </details>
      )}
    </article>
  );
}

export default function AppsView(props) {
  // Account changes also discard pending launches and every transient dialog.
  return <AppsViewSession key={String(props.user?.uid || '')} {...props} />;
}

function AppListControls({
  query, onQueryChange, favoritesOnly, onToggleFavorites, agents, selectedAgentUID, onSelectAgent,
  manageableOnly, onManageableChange, filterTriggerRef,
}) {
  return (
    <div className="cc-library-app-actions cc-skillhub-navigation-tools" role="group" aria-label="应用列表操作">
      <ToolbarSearch id="cc-apps-search-input" label="搜索应用" clearLabel="清除应用搜索"
        className="cc-library-search cc-skillhub-added-search" value={query} onChange={onQueryChange} focusOnRestore={false} />
      <button type="button" className="cc-library-list-button" aria-pressed={favoritesOnly} onClick={onToggleFavorites}>
        <Star size={16} fill={favoritesOnly ? 'currentColor' : 'none'} aria-hidden="true" /> 收藏
      </button>
      <LibraryFilter label="应用筛选" triggerRef={filterTriggerRef}>
        <LibraryFilterSelect label="来源 Agent" value={selectedAgentUID} onValueChange={onSelectAgent}>
          <option value="">全部 Agent</option>
          {agents.map(agent => <option key={agentUID(agent)} value={agentUID(agent)}>{agentOptionLabel(agent)}</option>)}
        </LibraryFilterSelect>
        <button type="button" className="cc-library-filter-toggle" role="switch"
          aria-checked={manageableOnly} onClick={() => onManageableChange(!manageableOnly)}>
          <span>我可管理</span>
          <span className="oc-settings-switch" aria-hidden="true"><span /></span>
        </button>
      </LibraryFilter>
    </div>
  );
}

function AppsViewSession({ user = null, initialManageableOnly = false, viewStateRef, reviewDrafts, embedded = false, headerControlsContainer = null,
  quickLaunch, onConsumeQuickLaunch }) {
  const userUID = String(user?.uid || '');
  const cachedView = useRef(viewStateRef?.current?.uid === userUID ? viewStateRef.current : null).current;
  const [agents, setAgents] = useState(() => cachedView?.agents || []);
  const [selectedAgentUID, setSelectedAgentUID] = useState(() => cachedView?.selectedAgentUID || '');
  const [apps, setApps] = useState(() => cachedView?.apps || []);
  const [loading, setLoading] = useState(true);
  const [showLoadingMotion, setShowLoadingMotion] = useState(false);
  const [failedAgentUIDs, setFailedAgentUIDs] = useState([]);
  const [resolvedAgentCount, setResolvedAgentCount] = useState(0);
  const [loadingAgentCount, setLoadingAgentCount] = useState(0);
  const [error, setError] = useState('');
  const [selectedApp, setSelectedApp] = useState(null);
  const [permissionApp, setPermissionApp] = useState(null);
  const [reviewAppId, setReviewAppId] = useState(() => (
    validAppId(new URLSearchParams(window.location.search).get('app_review'))
  ));
  const [historyAppId, setHistoryAppId] = useState(() => readHistoryAppId(userUID));
  const [openingID, setOpeningID] = useState('');
  const [launchFailure, setLaunchFailure] = useState(null);
  const [manageableOnly, setManageableOnly] = useState(() => Boolean(cachedView?.manageableOnly ?? initialManageableOnly));
  const [favoritesOnly, setFavoritesOnly] = useState(() => Boolean(cachedView?.favoritesOnly));
  const [query, setQuery] = useState(() => cachedView?.query || '');
  const { favoriteKeys, toggleFavorite } = useAppFavorites(user?.uid);
  const [editingApp, setEditingApp] = useState(null);
  const appsRequestRef = useRef(null);
  const savedDuringLoad = useRef(new Map());
  const openerId = useRef('');
  const launchRequestRef = useRef(0);
  const listRef = useRef(null);
  const filterTriggerRef = useRef(null);
  const listScrollTopRef = useRef(cachedView?.scrollTop || 0);
  const scope = JSON.stringify([query.trim(), selectedAgentUID, manageableOnly, favoritesOnly]);
  const lastScope = useRef(scope);

  // A new search or filter starts at the first match. Loading more cards,
  // reopening the library and coming back from a viewer keep the read position.
  useLayoutEffect(() => {
    if (lastScope.current === scope) return;
    lastScope.current = scope;
    listScrollTopRef.current = 0;
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [scope]);

  // Keep only catalogue data and browsing choices. Viewer URLs carry short-lived
  // launch credentials and must never be restored when returning to this page.
  useLayoutEffect(() => {
    if (!viewStateRef) return;
    viewStateRef.current = {
      uid: userUID,
      agents,
      apps,
      selectedAgentUID,
      manageableOnly,
      favoritesOnly,
      query,
      scrollTop: listScrollTopRef.current,
    };
  }, [viewStateRef, userUID, agents, apps, selectedAgentUID, manageableOnly, favoritesOnly, query]);

  const rememberListScroll = useCallback(() => {
    if (!listRef.current) return;
    listScrollTopRef.current = listRef.current.scrollTop;
    if (viewStateRef?.current?.uid === userUID) {
      viewStateRef.current.scrollTop = listScrollTopRef.current;
    }
  }, [viewStateRef, userUID]);

  const activeAppId = selectedApp?.id || reviewAppId || historyAppId;

  useLayoutEffect(() => {
    // .cc-apps-page is the scrolling element (height: 100%; overflow: auto).
    if (!activeAppId && listRef.current) listRef.current.scrollTop = listScrollTopRef.current;
  }, [activeAppId]);

  useEffect(() => {
    if (!loading) {
      setShowLoadingMotion(false);
      return undefined;
    }
    const timer = window.setTimeout(() => setShowLoadingMotion(true), 150);
    return () => window.clearTimeout(timer);
  }, [loading]);

  const loadApps = useCallback(async (retryAgents = null) => {
    savedDuringLoad.current.clear();
    appsRequestRef.current?.abort();
    const controller = new AbortController();
    appsRequestRef.current = controller;
    const { signal } = controller;
    setLoading(true);
    setError('');
    setFailedAgentUIDs([]);
    setResolvedAgentCount(0);
    setLoadingAgentCount(0);
    try {
      const result = retryAgents?.roster ? null : await loadAppRoster(signal);
      if (signal.aborted) return;
      const accessible = retryAgents?.roster ? [...retryAgents.roster] : [...new Map(normalizeAccessibleAgents(result, userUID)
        .map((agent) => [agentUID(agent), agent])).values()];
      accessible.sort((left, right) => agentTitle(left).localeCompare(agentTitle(right), 'zh-CN'));
      setAgents(accessible);
      setSelectedAgentUID((current) => accessible.some((agent) => agentUID(agent) === current) ? current : '');
      const sources = catalogSources(accessible, userUID);
      const targets = retryAgents?.uids ? sources.filter(agent => retryAgents.uids.includes(agentUID(agent))) : sources;
      setLoadingAgentCount(targets.length);
      const byUID = new Map(sources.map(agent => [agentUID(agent), agent]));
      // Remove cards for Agents that are no longer accessible as soon as the
      // fresh roster arrives. Cards for still-loading Agents remain visible.
      setApps(previous => previous.filter(app => byUID.has(agentUID(app.sourceAgent))
        && byUID.has(app.catalogUID ?? agentUID(app.sourceAgent))));
      let resolved = 0;
      const failed = [];
      // Deduplicate this refresh only. An older copy in a different window
      // must not block a fresh result if that window is later revoked.
      const refreshed = new Set();
      await loadAppCatalogs(targets, signal, (group, result, reason) => {
        const members = new Map(group.map(agent => [agentUID(agent), agent]));
        if (reason && !isLegacyApplicationCatalogUnavailable(reason)) {
          failed.push(...members.keys());
        }
        // Keep previously loaded cards on a temporary failure, never after a
        // loss of access or a move to the legacy-only catalogue.
        if (!reason || isLegacyApplicationCatalogUnavailable(reason) || [401, 403].includes(reason.status)
          || reason.data?.error === 'agent_forbidden') {
          const incoming = new Map();
          for (const app of normalizeApps(result).filter(isNewApplication)) {
            const publisher = String(app.agent ?? '');
            const key = String(app.id || app.url || '');
            if (!key || (refreshed.has(key) && !members.has(publisher))) continue;
            refreshed.add(key);
            // Publishing credit follows the Agent, but an application stays
            // in its original owner's directory if the Agent changes hands.
            const sourceAgent = byUID.get(publisher) || group[0];
            const catalogUID = agentUID(members.get(publisher) || group[0]);
            incoming.set(key, { ...app, ...(publisher === userUID && !app.subtitle ? { subtitle: '我创建的' } : {}),
              ...savedDuringLoad.current.get(key), sourceAgent, catalogUID });
          }
          setApps(previous => [
            ...previous.filter(app => !members.has(app.catalogUID ?? agentUID(app.sourceAgent))
              && !incoming.has(String(app.id || app.url || ''))),
            ...incoming.values(),
          ]);
        }
        resolved += group.length;
        setResolvedAgentCount(resolved - failed.length);
        setLoadingAgentCount(targets.length - resolved);
      });
      if (!signal.aborted) setFailedAgentUIDs(failed);
    } catch (error) {
      if (signal.aborted) return;
      if ([401, 403].includes(Number(error?.status))) {
        setAgents([]);
        setApps([]);
        setSelectedAgentUID('');
      }
      setResolvedAgentCount(0);
      setLoadingAgentCount(0);
      setError('Agent 列表暂时无法加载，请稍后重试。');
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, [userUID]);

  useEffect(() => {
    loadApps();
    return () => {
      appsRequestRef.current?.abort();
      launchRequestRef.current += 1;
    };
  }, [loadApps]);

  const visibleApps = useMemo(() => apps
    .filter((app) => !selectedAgentUID || agentUID(app.sourceAgent) === selectedAgentUID)
    .filter((app) => !manageableOnly || app.can_manage === true)
    .filter((app) => !favoritesOnly || favoriteKeys.includes(appKey(app)))
    .filter((app) => !query.trim() || [appTitle(app), appDescription(app), appSubtitle(app, app.sourceAgent), ...appTags(app)]
      .some((value) => value.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())))
    .sort((left, right) => appTimestamp(right) - appTimestamp(left)
      || appTitle(left).localeCompare(appTitle(right), 'zh-CN')), [apps, selectedAgentUID, manageableOnly, favoritesOnly, favoriteKeys, query]);
  const selectedAgent = agents.find((agent) => agentUID(agent) === selectedAgentUID);
  const emptyTitle = query.trim() ? '没有找到匹配的应用' : favoritesOnly ? '当前范围内还没有收藏的应用' : manageableOnly ? '当前范围内没有可管理的应用' : selectedAgent ? '这个 Agent 还没有共享应用' : '还没有共享应用';
  const emptyCopy = query.trim() ? '换一个关键词，或清除搜索后查看全部。'
    : favoritesOnly && (selectedAgent || manageableOnly) ? '退出收藏后，仍会保留当前筛选条件。'
    : embedded && (selectedAgent || manageableOnly) ? '调整筛选条件可浏览其他共享应用。'
    : favoritesOnly ? '点击应用卡片上的星标，即可在这里快速找到它。'
    : manageableOnly ? '切换到「全部应用」可继续浏览共享应用。' : 'Agent 分享的应用会出现在这里。';
  const selectedFailed = failedAgentUIDs.includes(selectedAgentUID);
  const hasCatalog = selectedAgentUID
    ? apps.some(app => agentUID(app.sourceAgent) === selectedAgentUID)
    : apps.length > 0;
  const failedNames = useMemo(() => {
    const failed = new Set(failedAgentUIDs);
    return catalogSources(agents, userUID).filter(agent => failed.has(agentUID(agent))).map(agentTitle).join('、');
  }, [agents, failedAgentUIDs, userUID]);
  let listError = error && apps.length ? '列表未刷新，已保留上次结果' : error;
  if (!error && selectedFailed) {
    listError = hasCatalog ? '这个 Agent 的应用未刷新，已保留上次结果' : '这个 Agent 的应用暂时无法加载，请重试。';
  } else if (!error && !selectedAgentUID && failedAgentUIDs.length) {
    if (!hasCatalog) listError = '共享应用暂时无法加载，请重试。';
    else if (failedAgentUIDs.length === catalogSources(agents, userUID).length) listError = '刷新失败，已保留上次的应用列表';
    else if (failedAgentUIDs.includes(userUID)) listError = failedAgentUIDs.length === 1
      ? '我的应用未刷新' : '部分应用未刷新，列表可能不完整';
    else listError = `${failedAgentUIDs.length} 个助手未刷新，列表可能不完整`;
  }
  const loadingSummary = loading && loadingAgentCount > 0
    ? `已加载 ${resolvedAgentCount} 个目录，正在读取 ${loadingAgentCount} 个` : '';

  const { requestDetach, dialog: detachDialog, pending: confirmingWindow } = useDetachSessionConfirm({
    message: '当前页面会保留。',
  });

  const wasConfirmingWindow = useRef(false);
  useLayoutEffect(() => {
    if (wasConfirmingWindow.current && !confirmingWindow && listRef.current) {
      const cards = [...listRef.current.querySelectorAll('[data-app-id]')];
      const source = cards.find(card => card.dataset.appId === openerId.current);
      const trigger = source?.querySelector('.cc-app-card-external:enabled')
        || listRef.current.querySelector('.cc-app-card-external:enabled, .cc-app-card-button:enabled');
      trigger?.focus({ preventScroll: true });
    }
    wasConfirmingWindow.current = confirmingWindow;
  }, [confirmingWindow]);

  const activeOpenRefRef = useRef('');
  const revokeActiveOpenRef = useCallback(() => {
    const ref = activeOpenRefRef.current;
    if (!ref) return;
    activeOpenRefRef.current = '';
    void api.revokeArtifactOpenBinding?.(ref)?.catch?.(() => {});
  }, []);

  useEffect(() => () => {
    revokeActiveOpenRef();
  }, [revokeActiveOpenRef]);

  const openApp = useCallback(async (app, target = 'viewer') => {
    if (!app?.id) return;
    if (target === 'window') openerId.current = String(app.id);
    const requestID = ++launchRequestRef.current;
    const id = String(app.id);
    setOpeningID(id);
    setLaunchFailure(current => current && appKey(current.app) === appKey(app)
      && current.target === target ? current : null);
    let viewerURL;
    let openRef = '';
    try {
      const launch = await api.requestArtifactLaunch({ app: id });
      viewerURL = launch?.launch_url;
      openRef = String(launch?.open_binding?.open_ref || '').trim();
    } catch {
      // Keep the catalogue or current preview available so the user can retry.
    }
    if (requestID !== launchRequestRef.current) {
      if (openRef) void api.revokeArtifactOpenBinding?.(openRef)?.catch?.(() => {});
      return;
    }
    setOpeningID('');
    if (!viewerURL) {
      if (openRef) void api.revokeArtifactOpenBinding?.(openRef)?.catch?.(() => {});
      setLaunchFailure({ app, target });
      return;
    }
    setLaunchFailure(null);
    rememberApp(userUID, id, appTitle(app));
    if (target === 'window') {
      requestDetach(app, () => window.open(viewerURL, '_blank', 'noopener,noreferrer'));
      return;
    }
    revokeActiveOpenRef();
    activeOpenRefRef.current = openRef;
    rememberListScroll();
    writeHistoryAppId(user, id);
    setHistoryAppId(id);
    setSelectedApp({ ...app, viewerURL });
  }, [rememberListScroll, requestDetach, revokeActiveOpenRef, user, userUID]);

  const returnToList = useCallback(() => {
    launchRequestRef.current += 1;
    revokeActiveOpenRef();
    setOpeningID('');
    setLaunchFailure(null);
    setSelectedApp(null);
    setHistoryAppId('');
    if (reviewAppId) {
      const url = new URL(window.location.href);
      url.searchParams.delete('app_review');
      const current = window.history.state;
      const state = current && typeof current === 'object' ? current : {};
      const { app: _removed, ...restView } = state.ccView && typeof state.ccView === 'object' ? state.ccView : {};
      const nextState = userUID ? { ...state, ccView: { ...restView, uid: user?.uid, view: 'apps' } } : window.history.state;
      window.history.replaceState(nextState, '', url);
      setReviewAppId('');
      return;
    }
    writeHistoryAppId(user, '');
  }, [reviewAppId, revokeActiveOpenRef, user, userUID]);

  useEffect(() => {
    const syncFromHistory = () => {
      const nextReviewId = validAppId(new URLSearchParams(window.location.search).get('app_review'));
      const nextHistoryId = readHistoryAppId(userUID);
      launchRequestRef.current += 1;
      setOpeningID('');
      setLaunchFailure(null);
      setReviewAppId(nextReviewId);
      setHistoryAppId(nextHistoryId);
      if (!nextReviewId && !nextHistoryId) {
        revokeActiveOpenRef();
        setSelectedApp(null);
      } else if (nextHistoryId) {
        setSelectedApp(current => {
          if (current && String(current.id) === nextHistoryId) return current;
          revokeActiveOpenRef();
          return null;
        });
      }
    };
    window.addEventListener('popstate', syncFromHistory);
    return () => window.removeEventListener('popstate', syncFromHistory);
  }, [revokeActiveOpenRef, userUID]);

  useEffect(() => {
    if (!quickLaunch || quickLaunch.uid !== userUID) return;
    // Resolve permissions again on every launch. The stored entry has no URL.
    const timer = setTimeout(() => {
      onConsumeQuickLaunch(null);
      if (!quickLaunch.item || reviewAppId) returnToList();
      if (quickLaunch.item) void openApp(apps.find(app => String(app.id) === quickLaunch.item.id) || quickLaunch.item);
    }, 0);
    return () => clearTimeout(timer);
  }, [quickLaunch, userUID, openApp, onConsumeQuickLaunch, returnToList, apps, reviewAppId]);

  const launchNotice = launchFailure && (
    <div className="cc-apps-state is-error cc-apps-launch-error">
      <span role="alert">暂时无法打开「{appTitle(launchFailure.app)}」。</span>
      <button type="button" className="cc-recovery-button"
        aria-disabled={Boolean(openingID) || undefined}
        aria-busy={Boolean(openingID) || undefined}
        onClick={() => { if (!openingID) void openApp(launchFailure.app, launchFailure.target); }}>
        {openingID ? '打开中' : '重试打开'}
      </button>
    </div>
  );

  const pageTitle = selectedAgent ? `${agentTitle(selectedAgent)}的应用` : '应用';
  const compact = error ? apps.length > 0 : hasCatalog;
  const inToolbar = (compact || loading) && embedded && headerControlsContainer;
  const shortError = error || selectedFailed || failedAgentUIDs.includes(userUID)
    ? '列表未刷新' : `${failedAgentUIDs.length} 个助手未刷新`;
  const listNotice = loading ? (
    (inToolbar ? showLoadingMotion && apps.length > 0 : loadingSummary) && (
      <div className="cc-apps-loading-progress" aria-hidden="true">{inToolbar ? '正在刷新…' : loadingSummary}</div>
    )
  ) : listError && (
    <div className={compact ? 'cc-apps-refresh-notice' : 'cc-apps-state is-error'} role="alert">
      <span title={failedNames || undefined}>
        <span className="cc-apps-notice-full">{listError}</span>
        {inToolbar && <span className="cc-apps-notice-short" aria-hidden="true">{shortError}</span>}
      </span>
      <button type="button" className={compact ? 'cc-apps-retry' : 'cc-recovery-button'}
        onClick={() => loadApps(!error && failedAgentUIDs.length ? { roster: agents, uids: failedAgentUIDs } : null)}>
        {compact && <RefreshCw size={14} aria-hidden="true" />}重试
      </button>
    </div>
  );

  if (activeAppId) {
    const catalogApp = apps.find(item => String(item.id) === String(activeAppId));
    const app = selectedApp ? { ...catalogApp, ...selectedApp } : (catalogApp || { id: activeAppId });
    return <ArtifactReviewViewer key={app.id} app={app} reviewDrafts={reviewDrafts} dedicated={Boolean(reviewAppId)} onBack={returnToList}
      onOpenWindow={!openingID ? () => openApp(app, 'window') : undefined}
      footer={<>{launchNotice}{detachDialog}</>} />;
  }

  const agentFilter = (
    <div className="cc-skillhub-agent-context cc-apps-agent-filter">
      <label className="cc-skillhub-bot-picker">
        <span className="cc-skillhub-agent-label"><AssistantBadge size={15} aria-hidden="true" /> 来源 Agent</span>
        <span className="cc-skillhub-select-wrap">
          <CustomSelect
            ariaLabel="选择 Agent"
            className="cc-skillhub-agent-select"
            density="comfortable"
            listboxAriaLabel="Agent 列表"
            menuClassName="cc-skillhub-agent-options"
            selectedLabelTitle={selectedAgent ? agentOptionLabel(selectedAgent) : '全部 Agent'}
            triggerClassName="cc-skillhub-agent-select-trigger"
            value={selectedAgentUID}
            onValueChange={setSelectedAgentUID}
          >
            <option value="" data-title="全部 Agent">全部 Agent</option>
            {agents.map((agent) => <option key={agentUID(agent)} value={agentUID(agent)} data-title={agentOptionLabel(agent)}>{agentOptionLabel(agent)}</option>)}
          </CustomSelect>
        </span>
      </label>
    </div>
  );
  return (
    <section ref={listRef} className="cc-apps-page" data-loading-region="" aria-label="共享应用" aria-busy={loading} onScroll={rememberListScroll}>
      {embedded && headerControlsContainer && createPortal(
        <>
          {inToolbar && listNotice}
          <AppListControls
            query={query} onQueryChange={setQuery}
            favoritesOnly={favoritesOnly} onToggleFavorites={() => setFavoritesOnly(current => !current)}
            agents={agents} selectedAgentUID={selectedAgentUID} onSelectAgent={setSelectedAgentUID}
            manageableOnly={manageableOnly} onManageableChange={setManageableOnly} filterTriggerRef={filterTriggerRef}
          />
        </>,
        headerControlsContainer,
      )}
      {!embedded && (
        <header className="cc-apps-header">
          <div>
            <h1>应用</h1>
            <p className="cc-apps-intro">{selectedAgent ? `${agentTitle(selectedAgent)}分享的应用` : '来自我的 Agent 和好友 Agent 的共享应用'}</p>
          </div>
          {agentFilter}
        </header>
      )}
      {!embedded && <div className="cc-apps-toolbar">
        <div className="cc-apps-toolbar-filters">
          <SlidingSegments value={manageableOnly ? 'manageable' : favoritesOnly ? 'favorites' : 'all'} className="cc-apps-scope" role="group" aria-label="应用范围">
            <button type="button" aria-pressed={!manageableOnly && !favoritesOnly} onClick={() => { setManageableOnly(false); setFavoritesOnly(false); }}>全部应用</button>
            <button type="button" aria-pressed={favoritesOnly} onClick={() => { setManageableOnly(false); setFavoritesOnly(true); }}>收藏</button>
            <button type="button" aria-pressed={manageableOnly} onClick={() => { setManageableOnly(true); setFavoritesOnly(false); }}>我可管理</button>
          </SlidingSegments>
        </div>
        <div className="cc-apps-toolbar-actions cc-skillhub-navigation-tools">
          <ToolbarSearch id="cc-apps-search-input" label="搜索应用" clearLabel="清除应用搜索"
            className="cc-library-search cc-skillhub-added-search" value={query} onChange={setQuery} />
          <button type="button" className="cc-apps-refresh icon-button" onClick={loadApps} disabled={loading} aria-label="刷新应用列表" title="刷新应用列表">
            <RefreshCw size={16} aria-hidden="true" className={loading ? 'is-spinning' : ''} />
          </button>
        </div>
      </div>}
      {embedded && (selectedAgent || manageableOnly) && (
        <div className="cc-library-filter-chips" role="group" aria-label="已选筛选条件">
          {selectedAgent && (
            <button type="button" aria-label={`清除来源 Agent 筛选 ${agentTitle(selectedAgent)}`}
              onClick={() => { setSelectedAgentUID(''); filterTriggerRef.current?.focus(); }}>
              <span>{agentTitle(selectedAgent)}</span><X size={14} aria-hidden="true" />
            </button>
          )}
          {manageableOnly && (
            <button type="button" aria-label="清除我可管理筛选"
              onClick={() => { setManageableOnly(false); filterTriggerRef.current?.focus(); }}>
              <span>我可管理</span><X size={14} aria-hidden="true" />
            </button>
          )}
        </div>
      )}

      {loading && <span className="cc-apps-loading-announcement" role="status">{loadingSummary || '正在加载共享应用…'}</span>}
      {!inToolbar && listNotice}
      {loading && apps.length === 0 && <div className="cc-apps-initial-loading">{showLoadingMotion && <LoadingState kind="apps" label="正在读取应用" announce={false} />}</div>}
      {!loading && (!listError || compact) && visibleApps.length === 0 && (
        <div className="cc-apps-state is-empty">
          <AppsGrid size={24} aria-hidden="true" />
          <strong>{emptyTitle}</strong>
          <span>{emptyCopy}</span>
          {!query.trim() && favoritesOnly && (
            <button type="button" className="cc-apps-retry" onClick={() => setFavoritesOnly(false)}>
              {manageableOnly ? '查看可管理应用' : selectedAgent ? '查看该助手的应用' : '查看全部应用'}
            </button>
          )}
        </div>
      )}
      {launchNotice}
      {visibleApps.length > 0 && (
        <div className="cc-apps-grid cc-apps-results">
          {visibleApps.map((app) => <AppCard key={appKey(app)} app={app} agent={app.sourceAgent} openingID={openingID} showOpeningStatus={!launchFailure} onOpen={openApp} onOpenWindow={(nextApp) => openApp(nextApp, 'window')} onEdit={setEditingApp} onPermissions={setPermissionApp} favorite={favoriteKeys.includes(appKey(app))} onToggleFavorite={toggleFavorite} />)}
        </div>
      )}
      {editingApp && <AppMetadataEditor key={`${user?.uid}:${editingApp.id}`} app={editingApp} onClose={() => setEditingApp(null)} onSaved={(updated) => {
        // An earlier list refresh must not overwrite the just-saved metadata.
        savedDuringLoad.current.set(String(editingApp.id), updated);
        setApps((current) => current.map((app) => app.id === editingApp.id
          ? { ...app, ...updated, sourceAgent: app.sourceAgent } : app));
        setEditingApp(null);
      }} />}
      {permissionApp && <ArtifactAnnotationPermissions key={permissionApp.id} app={permissionApp} onClose={() => setPermissionApp(null)} />}
      {detachDialog}
    </section>
  );
}
