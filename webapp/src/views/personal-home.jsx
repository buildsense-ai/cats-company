import { SubmitCreation } from '../widgets/creation-entry';
import { TideBar } from '../widgets/tide-fold';
import { TideFolders, TideMove } from '../widgets/tide-lazy';
import { useTideFolders } from '../utils/tide-folders';
import TideVaultCover, { useVaultCovers } from '../widgets/tide-vault-cover';
import React, { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { rememberApp } from '../utils/recent-apps';
import { ArrowDown, ArrowLeft, ArrowUp, Bot, Check, ChevronRight, Clock3, CornerUpLeft, Download, EyeOff, FileText, Image, LayoutGrid, List, ListChecks, Pencil, Search, Star, X } from 'lucide-react';
import { api, getAuthRevision } from '../api';
import { useFeedback } from '../components/feedback-system';
import { RecoverableChunkErrorBoundary } from '../components/chunk-error-boundary';
import { isOfficeVersionFile, officeVersionSource, resolveLatestOfficeVersion } from '../office/version-binding';
import { readStorageValue, removeStorageValue, writeStorageValue } from '../utils/storage-access';
import Avatar from '../widgets/avatar';
import { RefreshCw } from '../widgets/desktop-icons';
import { FilePreviewPanel, previewFileDescriptor } from '../widgets/chat-message';
import ArtifactReviewViewer from './artifact-review-viewer';
import { useDetachSessionConfirm } from '../widgets/detach-session-confirm';
import '../css/apps-view.css';
import { GatewayAnnotationPopover } from '../widgets/cloud-artifacts-panel';
import CustomSelect from '../widgets/custom-select';
import LoadingState from '../widgets/loading-state';
import AgentProfileView from './agent-profile-view';
import { ImageGalleryPreview } from './messages-view';
import { appKey, useAppFavorites } from './app-favorites';
import { homeURL, usePersonalHomeContent } from './personal-home-content';
import PersonalHomeFileThumbnail from './personal-home-file-thumbnail';
import { getWorkbenchPreview } from './personal-home-preview-cache';
import { workbenchDefinition, workbenchModuleNames } from './personal-workbench-definition';
import './personal-home.css';

const PersonalWorkbenchChat = lazy(() => import('./personal-workbench-chat'));

const sections = [
  { id: 'image', label: '图片', empty: '会话里的图片会出现在这里。', Icon: Image },
  { id: 'file', label: '文件', empty: '会话里的文档和文件会出现在这里。', Icon: FileText },
  { id: 'app', label: '应用', empty: '你创建或上传的应用会出现在这里。', Icon: LayoutGrid },
  { id: 'shortcuts', label: '常用工具', empty: '还没有常用工具。', Icon: Star },
];
const layouts = [{ id: 'grid', label: '卡片', Icon: LayoutGrid }, { id: 'list', label: '列表', Icon: List }];
const recentCategory = { id: 'recent', label: '最近', empty: '最近的图片、文件和应用会出现在这里。', Icon: Clock3 };
const allSearchCategory = { id: 'recent', label: '全部', Icon: Search };
const favoritesCategory = { id: 'favorites', label: '收藏', empty: '点击图片、文件或应用上的星标，即可在这里查看。', Icon: Star };
const favoriteApp = item => ({ id: item.appId || item.favoriteId || item.id });
const newestFirst = (a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0)
  || (b.messageId || 0) - (a.messageId || 0);
const pageSize = 12;
const loadMoreDistance = 120;
const favoriteLimit = 1024;
function vaultIssue(apps, failed, files) {
  const sources = new Set();
  if (files) sources.add('图片和文件');
  if (apps) {
    for (const key of failed || []) {
      if (key === 'timeout') sources.add('部分造物');
      else if (key === 'releases') sources.add('公开造物');
      else if (key === 'roster') sources.add('我的机器人列表');
      else if (key.startsWith('uploads:')) sources.add('机器人上传记录');
      else sources.add('我的应用');
    }
    if (!failed?.size) sources.add('部分造物');
  }
  return [...sources].join('、') + (apps && failed?.has('timeout') ? '读取超时。' : '暂时无法读取。');
}
const agentId = agent => String(agent?.uid || agent?.id || '');
const agentName = agent => agent.display_name || agent.username || '未命名助手';
const isOwnedAgent = agent => agent.relation === 'owner' || agent.is_owner === true;
const agentRelation = agent => isOwnedAgent(agent) ? '我的助手' : '已添加的助手';
const normalizeSearch = value => value.normalize('NFKC').toLowerCase();
const resultDate = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric' });
const sourceActionLabel = item => item.messageId ? '跳到原消息' : '回到原会话';

function resultRow(root, id) {
  return root && Array.from(root.querySelectorAll('[data-workbench-result]'))
    .find(row => row.dataset.workbenchResult === id);
}

function readResultPosition(key) {
  try {
    const position = JSON.parse(readStorageValue(key, 'sessionStorage'));
    return typeof position?.id === 'string' && typeof position.query === 'string'
      && Number.isSafeInteger(position.limit) && position.limit >= pageSize ? position : null;
  } catch { return null; }
}

function readDraft(key, app) {
  try {
    const pending = JSON.parse(readStorageValue(key));
    if (!pending || (pending.appId && pending.appId !== app.id)) return null;
    const normalized = workbenchDefinition(pending.definition || pending, app.definition.title);
    const definition = { ...normalized, favoriteIds: app.definition.favoriteIds };
    if (JSON.stringify(definition) === JSON.stringify(app.definition)) return null;
    const revision = pending.appId ? pending.revision : 1;
    return { appId: app.id, revision, definition };
  } catch { return null; }
}

// The HTML snapshot omits chat download URLs and app launch credentials.
function renderHomeHTML(home) {
  const doc = document.implementation.createHTMLDocument(home.title);
  doc.documentElement.lang = 'zh-CN';
  const charset = doc.createElement('meta');
  charset.setAttribute('charset', 'utf-8');
  doc.head.prepend(charset);
  const meta = doc.createElement('meta');
  meta.name = 'viewport';
  meta.content = 'width=device-width, initial-scale=1';
  doc.head.append(meta);
  const style = doc.createElement('style');
  style.textContent = 'body{margin:0;background:#f5f6f2;color:#18362d;font:16px/1.6 system-ui,sans-serif}main{max-width:900px;margin:auto;padding:clamp(24px,6vw,84px)}header{border-bottom:1px solid #becbc3;padding-bottom:2rem}h1{font-size:clamp(36px,8vw,72px);line-height:1.1;margin:0}p{white-space:pre-wrap}section{margin:2rem 0}ul{list-style:none;padding:0;display:grid;gap:10px}.grid ul{grid-template-columns:repeat(auto-fit,minmax(min(180px,100%),1fr))}li{background:#fff;border:1px solid #dae2dc;border-radius:12px;padding:14px;overflow-wrap:anywhere}small{display:block;color:#4b635b}';
  doc.head.append(style);
  const add = (parent, tag, text = '') => {
    const element = doc.createElement(tag);
    element.textContent = text;
    parent.append(element);
    return element;
  };
  const main = add(doc.body, 'main');
  main.className = home.layout === 'list' ? 'list' : 'grid';
  const header = add(main, 'header');
  add(header, 'h1', home.title);
  if (home.bio) add(header, 'p', home.bio);
  for (const id of home.modules) {
    const items = id === 'shortcuts' ? home.items.filter(item => home.shortcuts.includes(item.id)) : home.items.filter(item => item.section === id);
    if (!items.length) continue;
    const section = add(main, 'section');
    add(section, 'h2', workbenchModuleNames[id]);
    const list = add(section, 'ul');
    for (const item of items) add(list, 'li', item.title);
  }
  return '<!doctype html>\n' + doc.documentElement.outerHTML;
}

function downloadHome(html) {
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = '个人工作台清单.html';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function PersonalHome({
  tide = false, embedded = false, user, app, guidedVisit, onFinishGuide, reviewDrafts, onSave, onResolveAgent, onOpenTopic, onAddAssistant, onOpenProfile,
  onRetrySettings, settingsLoading, canCustomize,
}) {
  const dialogs = useFeedback();
  const key = `cc_personal_home_v1:${user.uid}`;
  const draftKey = `${key}:${app.localPreview ? 'local-preview:draft' : 'draft'}`;
  const searchKey = `${key}:search`;
  const categoryKey = `${key}:category`;
  const resultKey = `${key}:result-position`;
  const assistantKey = `${key}:assistant`;
  const saved = app.definition;
  const readOnly = app.readOnly === true;
  const [pending, setPending] = useState(() => canCustomize && !readOnly ? readDraft(draftKey, app) : null);
  const [draftStored, setDraftStored] = useState(true);
  const [saving, setSaving] = useState(false);
  const saveInFlight = useRef(false);
  const [query, setQuery] = useState(() => readStorageValue(searchKey, 'sessionStorage') || '');
  const homeRef = useRef(null);
  const moreResultsRef = useRef(null);
  const searchRef = useRef(null);
  const batchCancelRef = useRef(null);
  const categoryButtonRef = useRef(null);
  const imageTriggerRef = useRef(null);
  const previewRef = useRef(null);
  const chatRegionRef = useRef(null);
  const annotationTriggerRef = useRef(null);
  const annotationButtonRef = useRef(null);
  const { files, apps, agents, agentError, refresh, retry, more } = usePersonalHomeContent(user.uid, tide);
  const { favoriteKeys, toggleFavorite } = useAppFavorites(user.uid);
  const appFavorites = useMemo(() => new Set(favoriteKeys), [favoriteKeys]);
  const items = useMemo(() => [...files.items, ...apps.items].sort(newestFirst), [files.items, apps.items]);
  const archive = useTideFolders(tide ? key + ':tide-folders' : '');
  const folder = tide && archive.folders[archive.active];
  const moved = () => setSelected(null);
  const [categoryId, setCategoryId] = useState(() => readStorageValue(categoryKey, 'sessionStorage') || recentCategory.id);
  const [savedPosition] = useState(() => {
    const position = readResultPosition(resultKey);
    return position?.query === query && position.category === categoryId ? position : null;
  });
  const [maxVisible, setMaxVisible] = useState(savedPosition?.limit || pageSize);
  const resultReturnRef = useRef(savedPosition);
  const [selected, setSelected] = useState(null);
  const [savingFavorites, setSavingFavorites] = useState(false);
  const [gallery, setGallery] = useState(null);
  const [showIntro, setShowIntro] = useState(guidedVisit);
  const [selectedAgentId, setSelectedAgentId] = useState(() => readStorageValue(assistantKey, 'sessionStorage') || '');
  const [profileAgent, setProfileAgent] = useState(null);
  const profileTriggerRef = useRef(null);
  const [chatOpen, setChatOpen] = useState(false);
  const [editorAgent, setEditorAgent] = useState(null);
  const [agentPreview, setAgentPreview] = useState(null);
  const [annotating, setAnnotating] = useState(false);
  const [capture, setCapture] = useState(null);
  const [annotations, setAnnotations] = useState([]);
  const [feedback, setFeedback] = useState('');
  const [launch, setLaunch] = useState(null);
  const [openingApp, setOpeningApp] = useState('');
  const [launchFailure, setLaunchFailure] = useState('');
  const { requestDetach, dialog: detachDialog } = useDetachSessionConfirm({ message: '当前页面会保留。' });
  const favoriteNotice = useRef(null);
  useEffect(() => () => {
    if (favoriteNotice.current) dialogs.dismissToast?.(favoriteNotice.current);
  }, [dialogs.dismissToast]);
  const activeLaunch = useRef('');
  const releaseLaunch = () => {
    if (activeLaunch.current) void api.revokeArtifactOpenBinding?.(activeLaunch.current)?.catch?.(() => {});
    activeLaunch.current = '';
  };
  const [filePreview, setFilePreview] = useState(null);
  const fileReturnRef = useRef(null);
  const versionRequestRef = useRef(null);
  const versionIntentTimer = useRef(0);
  const pendingFileVersion = filePreview?.file === null ? filePreview.original : null;
  const [opening, setOpening] = useState(false);
  const [exportPreview, setExportPreview] = useState('');
  const launchRequest = useRef(0);
  const draft = pending?.definition;
  const home = agentPreview || draft || saved;
  const editing = Boolean(draft);
  const draftChanged = editing && JSON.stringify(draft) !== JSON.stringify(saved);
  const draftConflict = draftChanged && pending.revision !== app.revision;
  const hiddenIds = new Set(home.hiddenIds);
  const displayed = items.filter(item => !hiddenIds.has(item.id));
  const hidden = items.filter(item => hiddenIds.has(item.id));
  const visibleSections = home.modules.map(id => sections.find(section => section.id === id)).filter(Boolean);
  const hasMedia = home.modules.includes('image') || home.modules.includes('file');
  const hasApps = home.modules.includes('app') || home.modules.includes('shortcuts');
  const searchWords = visibleSections.length ? normalizeSearch(query.trim()).split(/\s+/).filter(Boolean) : [];
  const searching = searchWords.length > 0;
  const defaultCategory = searching ? allSearchCategory : recentCategory;
  const categories = [defaultCategory, ...visibleSections, ...(hasMedia || hasApps ? [favoritesCategory] : [])];
  const category = categories.find(item => item.id === categoryId) || defaultCategory;
  const favoriteSet = new Set(home.favoriteIds);
  const isFavorite = item => item.section === 'app'
    ? appFavorites.has(appKey(favoriteApp(item))) : favoriteSet.has(item.id);
  const shortcutSet = new Set(home.modules.includes('shortcuts') ? home.shortcuts : []);
  const includeItem = item => home.modules.includes(item.section) || shortcutSet.has(item.id);
  const categoryItems = displayed.filter(item => {
    if (folder && !folder.ids.includes(item.id)) return false;
    switch (category.id) {
      case 'recent': return includeItem(item);
      case 'favorites': return includeItem(item) && isFavorite(item);
      case 'shortcuts': return shortcutSet.has(item.id);
      default: return item.section === category.id;
    }
  });
  if (category.id === 'favorites' && appFavorites.size && apps.shared?.length) {
    categoryItems.push(...apps.shared.filter(item => (!folder || folder.ids.includes(item.id)) && !hiddenIds.has(item.id) && includeItem(item) && isFavorite(item)));
    categoryItems.sort(newestFirst);
  }
  if (category.id === 'shortcuts') categoryItems.sort((a, b) => home.shortcuts.indexOf(a.id) - home.shortcuts.indexOf(b.id));
  let results = categoryItems;
  if (searching) {
    const byTitle = [];
    const bySource = [];
    for (const item of categoryItems) {
      const title = normalizeSearch(item.title);
      const source = normalizeSearch(item.source || '');
      if (searchWords.every(word => title.includes(word))) byTitle.push(item);
      else if (searchWords.every(word => title.includes(word) || source.includes(word))) bySource.push(item);
    }
    results = [...byTitle, ...bySource];
  }
  const resultItems = results.slice(0, maxVisible);
  const vaultInfo = useVaultCovers(user.uid, tide ? resultItems : []);
  const withCollection = item => item.section === 'app' ? { ...item, collection: vaultInfo(item)?.category } : item;
  const nextVisible = Math.min(results.length, maxVisible + pageSize);
  const needsFavorites = hasMedia && category.id === 'favorites';
  const loadingFavorites = needsFavorites && settingsLoading;
  const missingFavorites = needsFavorites && !settingsLoading && (readOnly || app.localPreview);
  const readFiles = category.id === 'image' || category.id === 'file'
    || (hasMedia && category.id === 'recent') || (needsFavorites && favoriteSet.size > 0);
  const readApps = ['app', 'shortcuts'].includes(category.id)
    || (hasApps && (category.id === 'recent' || (category.id === 'favorites' && appFavorites.size > 0)));
  const hasMoreFiles = readFiles && Boolean(files.pending?.length)
    && (!needsFavorites || files.items.filter(item => favoriteSet.has(item.id)).length < favoriteSet.size);
  const scanFiles = hasMoreFiles && !files.incomplete && ((searching && resultItems.length < maxVisible)
    || category.id === 'favorites' || (Boolean(resultReturnRef.current) && !results.some(item => item.id === resultReturnRef.current.id)));
  const loading = loadingFavorites || (readFiles && files.loading) || (readApps && apps.loading) || scanFiles;
  useEffect(() => {
    if (scanFiles && !files.loading) more();
  }, [scanFiles, files.loading, files.pending]);
  const incomplete = (readFiles && files.incomplete) || (readApps && apps.incomplete);
  const selecting = selected !== null;
  const selection = selecting ? results.filter(item => selected.includes(item.id)).map(withCollection) : [];
  const mediaOnly = selection.every(item => item.section !== 'app');
  const canLoadMore = hasMoreFiles && !files.incomplete && !files.loading && !loadingFavorites;
  const BatchBar = tide ? TideBar : React.Fragment;
  const editItems = useMemo(() => {
    const recent = items.slice(0, 50);
    const targets = new Set(annotations.map(note => note.targetId).filter(Boolean));
    return [...recent, ...items.slice(50).filter(item => targets.has(item.id))]
      .map(({ id, title, section }) => ({ id, title, section }));
  }, [annotations, items]);
  const endSelection = () => {
    setSelected(null);
    categoryButtonRef.current?.focus({ preventScroll: true });
  };

  useEffect(() => {
    if (selecting) batchCancelRef.current?.focus({ preventScroll: true });
  }, [selecting]);

  useEffect(() => {
    const root = homeRef.current;
    const marker = moreResultsRef.current;
    if (!root || !marker || (nextVisible <= maxVisible && (!canLoadMore || resultItems.length < maxVisible))) return;
    const append = () => {
      if (nextVisible > maxVisible) setMaxVisible(current => Math.max(current, nextVisible));
      else if (canLoadMore) more();
    };
    if (typeof IntersectionObserver !== 'function') {
      const check = () => {
        if (marker.getBoundingClientRect().top <= root.getBoundingClientRect().bottom + loadMoreDistance) append();
      };
      root.addEventListener('scroll', check, { passive: true });
      window.addEventListener('resize', check);
      check();
      return () => {
        root.removeEventListener('scroll', check);
        window.removeEventListener('resize', check);
      };
    }
    let active = true;
    const observer = new IntersectionObserver(entries => {
      if (!active || !entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      append();
    }, { root, rootMargin: `0px 0px ${loadMoreDistance}px 0px` });
    observer.observe(marker);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [category.id, exportPreview, filePreview, launch, maxVisible, nextVisible, query, canLoadMore, files.pending]);

  useEffect(() => {
    if (!selecting || savingFavorites) return;
    const cancel = event => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        setSelected(null);
        categoryButtonRef.current?.focus({ preventScroll: true });
      }
    };
    document.addEventListener('keydown', cancel);
    return () => document.removeEventListener('keydown', cancel);
  }, [selecting, savingFavorites]);
  useEffect(() => {
    if (!annotating || capture) return;
    const cancel = event => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      setAnnotating(false);
      annotationButtonRef.current?.focus({ preventScroll: true });
    };
    document.addEventListener('keydown', cancel);
    return () => document.removeEventListener('keydown', cancel);
  }, [annotating, capture]);

  const prepareFileVersion = React.useCallback(file => {
    const source = officeVersionSource(file);
    const key = JSON.stringify([getAuthRevision(), source, file.url]);
    const previous = versionRequestRef.current;
    if (previous?.key === key && Date.now() - previous.startedAt < 4000) return previous.promise;
    previous?.controller.abort();
    const controller = new AbortController();
    const promise = resolveLatestOfficeVersion(file, binding => api.getFileVersionBinding(binding, {
      signal: controller.signal, timeoutMs: 8000,
    }), undefined, user.uid).catch(() => file);
    versionRequestRef.current = { key, controller, promise, startedAt: Date.now() };
    return promise;
  }, [user.uid]);
  useEffect(() => () => {
    launchRequest.current += 1;
    releaseLaunch();
    window.clearTimeout(versionIntentTimer.current);
    versionRequestRef.current?.controller.abort();
  }, []);
  useEffect(() => {
    if (!pendingFileVersion) return;
    let current = true;
    void prepareFileVersion(pendingFileVersion).then(resolved => {
      if (!current) return;
      const file = previewFileDescriptor(resolved)?.canPreview ? resolved : pendingFileVersion;
      const buffer = getWorkbenchPreview(previewFileDescriptor(file));
      setFilePreview(previous => previous?.original === pendingFileVersion ? { ...previous, file, buffer } : previous);
    });
    return () => { current = false; };
  }, [pendingFileVersion, prepareFileVersion]);

  function clearResultPosition() {
    resultReturnRef.current = null;
    removeStorageValue(resultKey, 'sessionStorage');
  }

  useLayoutEffect(() => {
    const restore = resultReturnRef.current;
    const root = homeRef.current;
    if (!restore || !root || loading) return;
    if (restore.query !== query || restore.category !== category.id) {
      clearResultPosition();
      return;
    }
    const index = results.findIndex(item => item.id === restore.id);
    if (index >= maxVisible) {
      setMaxVisible(Math.ceil((index + 1) / pageSize) * pageSize);
      return;
    }
    const row = resultRow(root, restore.id);
    if (row && Number.isFinite(restore.offset)) {
      root.scrollTop += row.getBoundingClientRect().top - root.getBoundingClientRect().top - restore.offset;
    } else if (Number.isFinite(restore.scrollTop)) root.scrollTop = restore.scrollTop;
    (row?.querySelector('button.cc-personal-card-open, a.cc-personal-card-open') || searchRef.current)?.focus({ preventScroll: true });
    clearResultPosition();
  }, [category.id, loading, maxVisible, query, results, resultKey]);

  useLayoutEffect(() => {
    const restore = fileReturnRef.current;
    if (filePreview || launch || !restore) return;
    fileReturnRef.current = null;
    if (homeRef.current) homeRef.current.scrollTop = restore.scrollTop;
    const original = resultRow(homeRef.current, restore.id)?.querySelector('.cc-personal-card-open');
    (original || searchRef.current)?.focus({ preventScroll: true });
  }, [filePreview, launch]);

  // Preserve the first visible card while a refreshed snapshot reorders the
  // grid. Track only the visible edge and restore before the next paint.
  const scrollAnchor = useRef(null);
  const rememberAnchor = () => {
    const root = homeRef.current;
    if (!root?.scrollTop) { scrollAnchor.current = null; return; }
    const top = root.getBoundingClientRect().top;
    const row = [...root.querySelectorAll('[data-workbench-result]')].find(node => node.getBoundingClientRect().bottom > top);
    scrollAnchor.current = row ? { id: row.dataset.workbenchResult, offset: row.getBoundingClientRect().top - top } : null;
  };
  useLayoutEffect(() => {
    const root = homeRef.current;
    const anchor = scrollAnchor.current;
    if (!root || !anchor || resultReturnRef.current || filePreview || launch) return;
    const row = resultRow(root, anchor.id);
    if (row) root.scrollTop += row.getBoundingClientRect().top - root.getBoundingClientRect().top - anchor.offset;
    rememberAnchor();
  }, [items]);
  const resetResults = () => {
    scrollAnchor.current = null;
    clearResultPosition();
    if (homeRef.current) homeRef.current.scrollTop = 0;
    setMaxVisible(pageSize);
    setSelected(null);
  };
  const changeQuery = value => {
    resetResults();
    setQuery(value);
    if (value.trim()) writeStorageValue(searchKey, value, 'sessionStorage');
    else removeStorageValue(searchKey, 'sessionStorage');
  };
  const pickCategory = id => {
    resetResults();
    setCategoryId(id);
    writeStorageValue(categoryKey, id, 'sessionStorage');
  };
  const edit = patch => {
    if (saving || !pending) return;
    const next = { ...pending, definition: { ...home, ...patch } };
    setDraftStored(writeStorageValue(draftKey, JSON.stringify(next)));
    setPending(next);
  };
  const clearDraft = () => {
    if (JSON.stringify(readDraft(draftKey, app)) === JSON.stringify(pending)) removeStorageValue(draftKey);
    setPending(null);
    setDraftStored(true);
  };
  const discardDraft = async () => {
    if (draftChanged && !await dialogs.confirm({
      title: '放弃当前草稿？', confirmLabel: '放弃草稿', cancelLabel: '继续编辑', tone: 'danger',
    })) return;
    clearDraft();
    setFeedback('');
  };
  const toggleSelected = id => {
    setSelected(current => current.includes(id) ? current.filter(value => value !== id) : [...current, id]);
  };
  const saveFavorites = async (ids, remove) => {
    if (readOnly || saveInFlight.current || editing || !ids.length) return;
    const favoriteIds = remove ? saved.favoriteIds.filter(id => !ids.includes(id)) : [...new Set([...saved.favoriteIds, ...ids])];
    if (favoriteIds.length > favoriteLimit) {
      dialogs.notify('收藏已满，请先取消几项收藏。');
      return;
    }
    if (favoriteIds.length === saved.favoriteIds.length) {
      if (selecting) endSelection();
      return;
    }
    saveInFlight.current = true;
    setSavingFavorites(true);
    try {
      await onSave({ ...saved, favoriteIds }, app.revision);
      if (!homeRef.current) return;
      if (selecting) {
        setSelected(null);
        if (document.activeElement === document.body) categoryButtonRef.current?.focus({ preventScroll: true });
      }
      const addedMessage = app.localPreview ? '已收藏到此浏览器' : '已收藏';
      if (favoriteNotice.current) dialogs.dismissToast?.(favoriteNotice.current);
      const count = Math.abs(favoriteIds.length - saved.favoriteIds.length);
      const message = remove ? '已取消收藏' : addedMessage;
      favoriteNotice.current = dialogs.notify(count > 1 ? `${message} ${count} 项` : message, { tone: 'success' });
    } catch (error) {
      dialogs.notify(error.status === 409 ? '收藏列表有更新，请再试一次。' : '暂时无法更新收藏，请重试。', { tone: 'error' });
    } finally {
      saveInFlight.current = false;
      setSavingFavorites(false);
    }
  };
  const save = async revision => {
    if (saveInFlight.current) return;
    const next = { ...draft, title: draft.title.trim(), bio: draft.bio.trim(), favoriteIds: saved.favoriteIds };
    if (!next.title) return;
    saveInFlight.current = true;
    setSaving(true);
    setFeedback('');
    const storedDraft = readStorageValue(draftKey);
    const ownsStoredDraft = JSON.stringify(readDraft(draftKey, app)) === JSON.stringify(pending);
    try {
      await onSave(next, revision);
      if (ownsStoredDraft && readStorageValue(draftKey) === storedDraft) removeStorageValue(draftKey);
      setPending(null);
      setDraftStored(true);
      setFeedback(app.localPreview ? '工作台设置已保存在此浏览器。' : '工作台应用已保存到账号。');
    } catch (error) {
      if (error.status !== 409) setFeedback('暂时无法保存应用，草稿仍保留，可重试。');
    } finally {
      saveInFlight.current = false;
      setSaving(false);
    }
  };
  const replaceVersion = async () => {
    if (await dialogs.confirm({
      title: '用当前草稿保存新版本？',
      message: app.localPreview ? '此浏览器里的工作台设置将由这份草稿替换。' : '账号里最新保存的设置将由这份草稿替换。',
      confirmLabel: '保存新版本', cancelLabel: '继续编辑',
    })) await save(app.revision);
  };

  const canLeave = () => {
    if (!draftChanged || (draftStored && JSON.stringify(readDraft(draftKey, app)) === JSON.stringify(pending))) return true;
    return dialogs.confirm({
      title: '放弃未保存的修改？',
      confirmLabel: '放弃修改',
      cancelLabel: '继续编辑',
      tone: 'danger',
    });
  };

  async function goToConversation(resolve, failure, location, result) {
    if (!await canLeave()) return;
    const requestId = ++launchRequest.current;
    setOpeningApp('');
    setOpening(true);
    setFeedback('');
    try {
      const topic = await resolve();
      if (requestId === launchRequest.current && topic?.topicId) {
        if (result) writeStorageValue(resultKey, JSON.stringify({ ...result, query, category: category.id, limit: maxVisible }), 'sessionStorage');
        onOpenTopic(topic, location);
      }
    } catch {
      if (requestId === launchRequest.current) setFeedback(failure);
    } finally {
      if (requestId === launchRequest.current) setOpening(false);
    }
  }

  function openSource(item) {
    const position = fileReturnRef.current?.id === item.id ? fileReturnRef.current : captureResultPosition(item.id);
    return goToConversation(() => item.topic, '暂时无法打开原会话，请确认你仍有访问权限。', { messageId: item.messageId }, position);
  }

  const selectedAgent = agents?.find(agent => agentId(agent) === selectedAgentId) || agents?.find(isOwnedAgent) || agents?.[0];
  const availableEditor = selectedAgent && isOwnedAgent(selectedAgent) ? selectedAgent : agents?.find(isOwnedAgent);
  const closeEditChat = () => {
    setChatOpen(false);
    setAgentPreview(null);
    setAnnotating(false);
    setCapture(null);
    setAnnotations([]);
  };
  const openEditChat = () => {
    setEditorAgent(availableEditor);
    setChatOpen(true);
    setFeedback('');
  };
  const openManualEdit = () => {
    closeEditChat();
    setPending({ appId: app.id, revision: app.revision, definition: saved });
  };
  const toggleApplicationAnnotation = () => {
    if (!editorAgent && !availableEditor) {
      openEditChat();
      return;
    }
    setCapture(null);
    setAnnotating(!annotating);
    if (!annotating) dialogs.notify('点工作台上的区域或卡片，写下修改意见。');
  };
  const cancelCapture = React.useCallback(() => {
    setCapture(null);
    annotationTriggerRef.current?.focus({ preventScroll: true });
  }, []);
  const annotationAnchor = (label, targetId = '') => annotating && <button type="button" className="cc-workbench-annotation-anchor"
    aria-label={`批注 ${label}`} title={`批注 ${label}`} onClick={event => {
      annotationTriggerRef.current = event.currentTarget;
      setCapture({ frame: event.currentTarget, targetId, target: { text: label, rect: { x: 0, y: 0, width: 1, height: 1 } } });
    }} />;
  const previewAgentEdit = definition => {
    setAgentPreview(definition);
    if (definition && window.matchMedia('(max-width: 870px)').matches) {
      previewRef.current?.scrollIntoView({ block: 'start' });
    }
  };
  async function applyAgentEdit(definition, revision) {
    if (saveInFlight.current) throw Error('正在保存另一项工作台修改，请稍后重试。');
    saveInFlight.current = true;
    try {
      await onSave(definition, revision);
      dialogs.notify('工作台修改已保存。', { tone: 'success' });
    } finally {
      saveInFlight.current = false;
    }
  }

  function selectAgent(id) {
    setSelectedAgentId(id);
    writeStorageValue(assistantKey, id, 'sessionStorage');
  }

  function openAssistantDetails(event) {
    if (!selectedAgent) return;
    if (isOwnedAgent(selectedAgent)) {
      event.currentTarget.focus({ preventScroll: true });
      window.dispatchEvent(new CustomEvent('cc:open-agent-manager', {
        detail: { agentId: agentId(selectedAgent) },
      }));
    } else {
      profileTriggerRef.current = event.currentTarget;
      setProfileAgent(selectedAgent);
    }
  }

  function findAssistant() {
    if (selectedAgent) {
      void goToConversation(() => onResolveAgent(selectedAgent), '暂时无法打开助手，请稍后重试。');
      return;
    }
    if (agentError) {
      refresh();
      return;
    }
    if (agents?.length === 0) onAddAssistant();
  }

  async function openApp(item, separate = false) {
    const requestId = ++launchRequest.current;
    setOpeningApp(item.id);
    setLaunchFailure('');
    setOpening(false);
    setFeedback('');
    try {
      const result = await api.requestArtifactLaunch({ app: item.appId });
      const openRef = result?.open_binding?.open_ref;
      const url = homeURL(result?.launch_url);
      if (requestId !== launchRequest.current || !url) {
        if (openRef) void api.revokeArtifactOpenBinding?.(openRef)?.catch?.(() => {});
        if (requestId !== launchRequest.current) return;
        throw Error('missing launch URL');
      }
      rememberApp(user.uid, item.appId, item.title);
      if (separate) {
        requestDetach({ id: item.appId, title: item.title }, () => window.open(url, '_blank', 'noopener,noreferrer'));
        return;
      }
      fileReturnRef.current = captureResultPosition(item.id);
      activeLaunch.current = openRef;
      setLaunch({ item, id: item.appId, title: item.title, viewerURL: url });
    } catch {
      if (requestId === launchRequest.current) setLaunchFailure(item.id);
    } finally {
      if (requestId === launchRequest.current) setOpeningApp('');
    }
  }

  function captureResultPosition(id) {
    const root = homeRef.current;
    const row = resultRow(root, id);
    return { id, scrollTop: root?.scrollTop || 0,
      offset: row ? row.getBoundingClientRect().top - root.getBoundingClientRect().top : null };
  }

  // Keep the entry free of filenames, URLs and access tokens. Forward can
  // reopen only a result still present in this account's live list.
  const previewEntry = useRef(null);
  const previewRestore = useRef(null);
  previewRestore.current = id => {
    const item = results.find(row => row.id === id);
    if (!item || !homeURL(item.url || item.thumbnail)) return;
    if (item.section === 'image') setGallery(id);
    else if (item.section === 'file') openFile(item, fileFromItem(item), false);
  };
  useEffect(() => {
    const restore = event => {
      const entry = previewEntry.current;
      if (!entry) return;
      if (event.state?.ccView?.view === 'personal-home' && event.state.ccView.uid === user.uid
        && event.state.ccView.preview === entry.key) {
        previewRestore.current(entry.id);
      } else {
        setFilePreview(null);
        setGallery(null);
      }
    };
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, [user.uid]);

  function rememberPreview(item) {
    const state = window.history.state;
    if (state?.ccView?.view !== 'personal-home' || state.ccView.uid !== user.uid) return;
    const key = window.crypto.randomUUID?.() || String(performance.now());
    try {
      const next = { ...state, ccView: { ...state.ccView, preview: key } };
      if (state.ccView.preview) window.history.replaceState(next, '');
      else window.history.pushState(next, '');
      previewEntry.current = { id: item.id, key };
    } catch { /* Embedded viewers may disable history. Local close still works. */ }
  }
  function closePreview() {
    setFilePreview(null);
    setGallery(null);
    if (previewEntry.current && window.history.state?.ccView?.preview === previewEntry.current.key) {
      window.history.back();
    }
  }

  function fileFromItem(item) {
    return {
      name: item.title, url: homeURL(item.url), mime_type: item.mimeType, size: item.size, file_key: item.fileKey,
      topic_id: item.topic?.topicId, source_message_id: item.messageId, source_attachment_index: item.attachmentIndex,
    };
  }

  function openFile(item, file, push = true) {
    if (push) rememberPreview(item);
    window.clearTimeout(versionIntentTimer.current);
    fileReturnRef.current = captureResultPosition(item.id);
    const needsVersion = isOfficeVersionFile(file) && officeVersionSource(file);
    setFilePreview({ item, file: needsVersion ? null : file, original: file,
      buffer: needsVersion ? undefined : getWorkbenchPreview(previewFileDescriptor(file)) });
    setFeedback('');
    if (homeRef.current) homeRef.current.scrollTop = 0;
  }

  function warmFileVersion(file) {
    if (!isOfficeVersionFile(file) || !officeVersionSource(file)) return;
    window.clearTimeout(versionIntentTimer.current);
    versionIntentTimer.current = window.setTimeout(() => { void prepareFileVersion(file); }, 120);
  }

  function openGallery(item, trigger) {
    rememberPreview(item);
    imageTriggerRef.current = trigger;
    setGallery(item.id);
  }
  const galleryItems = gallery ? results.filter(value => value.section === 'image' && (value.url || value.thumbnail))
    .map(value => ({ id: value.id, payload: { url: value.url || value.thumbnail, name: value.title } })) : [];
  const galleryIndex = galleryItems.findIndex(value => value.id === gallery);
  useEffect(() => {
    if (gallery && galleryIndex < 0 && !loading) setGallery(null);
  }, [gallery, galleryIndex, loading]);

  const gridLayout = tide ? category.id === 'app' && !searching : !searching && home.layout === 'grid';

  const mixedGrid = gridLayout && (tide || (['recent', 'favorites'].includes(category.id) && resultItems.some(item => item.section !== 'app')));
  function renderItem(item) {
    const Icon = sections.find(section => section.id === item.section)?.Icon || FileText;
    const media = item.section === 'image' || item.section === 'file';
    const favorite = isFavorite(item);
    const checked = selecting && selected.includes(item.id);
    const link = homeURL(item.url);
    const thumbnail = item.thumbnail || (item.section === 'image' ? link : '');
    const file = item.section === 'file' && link ? fileFromItem(item) : null;
    const descriptor = file ? previewFileDescriptor(file) : null;
    const showActions = !editing && !selecting;
    const favoriteLabel = favorite ? '取消收藏' : '收藏';
    const sourceLabel = sourceActionLabel(item);
    const date = searching ? Date.parse(item.updatedAt) : NaN;
    const label = `打开 ${item.title}`;
    const cardClass = 'cc-personal-card-open';
    const content = <>
      {tide && item.section === 'app' ? <TideVaultCover item={item} cover={vaultInfo(item)?.cover}/> :
      <PersonalHomeFileThumbnail key={JSON.stringify([thumbnail, descriptor?.key, item.updatedAt, gridLayout])} Icon={Icon}
        thumbnail={thumbnail} descriptor={descriptor} showFilePreview={item.section === 'file' && gridLayout}
        cacheKey={descriptor && JSON.stringify([user.uid, descriptor.key, item.updatedAt])} />}
      <span className="cc-personal-item-copy">
        <strong title={item.title}>{item.title}</strong>
        {(tide || searching || (!media && !mixedGrid)) && <small title={item.source}>
          {tide && !media ? vaultInfo(item)?.category || (item.source === '我的应用' ? '我的造物' : item.source) : item.source}
        </small>}
      </span>
    </>;
    let card = <div className={cardClass}>{content}</div>;
    if (selecting && (tide || media)) {
      card = <button type="button" className={cardClass} aria-label={`选择 ${item.title}`} aria-pressed={checked}
        disabled={savingFavorites} onClick={() => toggleSelected(item.id)}>{content}
        <span className="cc-personal-checkbox" aria-hidden="true">{checked && <Check size={13} />}</span>
      </button>;
    } else if (!editing && !selecting) {
      if (item.section === 'image' && (link || thumbnail)) {
        card = <button type="button" className={cardClass} aria-label={label} data-gallery-item-id={item.id}
          onClick={event => openGallery(item, event.currentTarget)}>{content}</button>;
      } else if (item.appId) {
        card = <button type="button" className={cardClass} aria-label={label} onClick={() => openApp(item)}
          disabled={openingApp === item.id} aria-busy={openingApp === item.id}>{content}</button>;
      } else if (link) {
        card = !chatOpen && descriptor?.canPreview
          ? <button type="button" className={cardClass} aria-label={label}
            onPointerEnter={event => { if (event.pointerType !== 'touch') warmFileVersion(file); }}
            onPointerLeave={() => window.clearTimeout(versionIntentTimer.current)}
            onFocus={() => warmFileVersion(file)}
            onBlur={() => window.clearTimeout(versionIntentTimer.current)}
            onClick={() => openFile(item, file)}>{content}</button>
          : <a className={cardClass} href={link} target="_blank" rel="noreferrer" aria-label={label}>{content}</a>;
      }
    }
    return <li key={item.id} draggable={tide || undefined} onDragStart={tide ? e => e.dataTransfer.setData('application/x-tide-item', item.id) : undefined} data-workbench-result={item.id} data-item-kind={item.section}
      className={`${editing || showActions ? 'has-actions' : ''}${showActions && media ? ' has-media-actions' : ''}${checked ? ' is-selected' : ''}`}>
      {card}
      {openingApp === item.id && <small role="status" className="cc-personal-app-status">正在打开…</small>}
      {launchFailure === item.id && <div role="alert" className="cc-personal-app-status">暂时无法打开。<button type="button" onClick={() => openApp(item)}>重试</button></div>}
      {tide && showActions && <TideMove item={item} state={archive} onMoved={moved}/>}
      {searching && <div className="cc-personal-result-details">
        {!isNaN(date) && <time dateTime={item.updatedAt}>{resultDate.format(date)}</time>}
      </div>}
      {editing ? <button type="button" className="cc-personal-icon-btn" disabled={saving || home.hiddenIds.length >= 1024}
        onClick={() => edit({ hiddenIds: [...home.hiddenIds, item.id] })}
        aria-label={`在主页隐藏 ${item.title}`} title="在主页隐藏"><EyeOff size={17} /></button>
        : showActions && <div className="cc-personal-item-actions">
          <button type="button" className="cc-personal-icon-btn cc-personal-favorite-action"
            aria-label={`${favoriteLabel} ${item.title}`} aria-pressed={favorite}
            title={media && readOnly ? settingsLoading ? '正在读取收藏' : '工作台设置暂时无法同步' : favoriteLabel}
            disabled={media && (readOnly || savingFavorites)}
            onClick={() => media ? void saveFavorites([item.id], favorite) : toggleFavorite(favoriteApp(item))}>
            <Star size={16} aria-hidden="true" fill={favorite ? 'currentColor' : 'none'} />
          </button>
          {item.topic && <button type="button" className="cc-personal-icon-btn" disabled={opening}
            title={sourceLabel} aria-label={`${sourceLabel} · ${item.title}`} onClick={() => openSource(item)}>
            <CornerUpLeft size={16} aria-hidden="true" />
          </button>}
        </div>}
      {annotationAnchor(item.title, item.id)}
    </li>;
  }

  const assistantAction = selectedAgent ? (opening ? '打开中…' : '去聊天')
    : agentError ? '重试' : agents ? '添加助手' : '读取中…';
  const showWorkbenchActions = canCustomize && !readOnly && !filePreview && !editing && !launch && !exportPreview;
  const showSettingsRefresh = Boolean((readOnly || app.localPreview) && onRetrySettings);
  const settingsRefreshLabel = settingsLoading ? '正在同步工作台设置' : '重试同步工作台设置';
  if (launch) return <ArtifactReviewViewer key={launch.id} app={launch} reviewDrafts={reviewDrafts}
    backLabel="返回工作台" onBack={() => {
      ++launchRequest.current;
      releaseLaunch();
      setLaunch(null);
      setLaunchFailure('');
      setOpeningApp('');
    }}
    onOpenWindow={openingApp ? undefined : () => openApp(launch.item, true)}
    footer={<>{detachDialog}{launchFailure && <p role="alert">暂时无法打开新页面，请重试。</p>}</>} />;

  const Root = embedded ? 'section' : 'main';
  return <Root className="cc-personal-home" ref={homeRef} onScroll={rememberAnchor} aria-label={tide ? "个人仓库" : "个人工作台"} data-artifact-id={app.id} data-artifact-kind="personal-workbench"
    onWheelCapture={() => { if (resultReturnRef.current) clearResultPosition(); }}>
    <div className="cc-personal-shell">
      {(filePreview || showWorkbenchActions) && <header className="cc-personal-top">
        {filePreview && <button type="button" className="cc-personal-icon-btn" onClick={closePreview}
          aria-label={searching ? '返回搜索结果' : '返回成果列表'}><ArrowLeft size={19} aria-hidden="true" /></button>}
        <div className="cc-personal-top-actions">
          {filePreview?.item.topic && <button type="button" className="oc-btn oc-btn-default" disabled={opening}
            onClick={() => openSource(filePreview.item)}><CornerUpLeft size={15} aria-hidden="true" />{sourceActionLabel(filePreview.item)}</button>}
          {showWorkbenchActions && <button ref={annotationButtonRef} type="button"
            className="oc-btn oc-btn-default cc-personal-annotation-toggle" aria-pressed={annotating}
            disabled={savingFavorites || selecting || (!agents && !agentError)}
            onClick={toggleApplicationAnnotation}><Pencil size={15} aria-hidden="true" />{annotating ? '退出批注' : '批注'}</button>}
          {showWorkbenchActions && !chatOpen && <button type="button" className="oc-btn oc-btn-primary"
            disabled={annotating || savingFavorites || selecting || (!agents && !agentError)} onClick={openEditChat}><Pencil size={15} /> 编辑工作台</button>}
        </div>
      </header>}
      {feedback && <p className="cc-personal-feedback" role="status">{feedback}</p>}
      {exportPreview ? <section className="cc-personal-launch" aria-labelledby="cc-personal-export-title">
        <div className="cc-personal-panel-head"><h2 id="cc-personal-export-title">工作台清单预览</h2>
          <div className="cc-personal-actions"><button type="button" className="oc-btn oc-btn-default" onClick={() => setExportPreview('')}>返回编辑</button>
            <button type="button" className="oc-btn oc-btn-primary" onClick={() => downloadHome(exportPreview)}><Download size={15} /> 下载 HTML</button></div>
        </div>
        <p className="cc-personal-feedback">清单包含工作台标题、简介和内容名称。原文件和应用在工作台里打开。</p>
        <iframe srcDoc={exportPreview} sandbox="" title="导出的个人主页" />
      </section> : filePreview ? <section className="v3-file-preview-shell cc-personal-file-preview" aria-label="工作台文件预览">
        {filePreview.file ? <FilePreviewPanel file={filePreview.file} previewBuffer={filePreview.buffer} onClose={closePreview} />
          : <LoadingState kind="document" label="正在读取文件版本" className="v3-file-preview-state" />}
      </section> : <>
        <div className={editing || chatOpen ? 'cc-personal-workarea is-editing' : 'cc-personal-workarea'}>
          <div ref={previewRef} className="cc-personal-preview">
            {agentPreview && <div className="cc-workbench-preview-banner">
              <span role="status">正在预览助手建议</span>
              <button type="button" className="cc-personal-export-action" onClick={() => chatRegionRef.current?.scrollIntoView({ block: 'start' })}>
                返回修改建议
              </button>
            </div>}
            {tide && <div className="tide-vault-title"><h1>个人仓库</h1><SubmitCreation uid={user.uid}/></div>}
            <section className="cc-personal-cover" hidden={tide}>
              <div className="cc-personal-cover-heading">
                <div className={`cc-personal-identity${onOpenProfile && !annotating ? ' is-interactive' : ''}`}>
                  <Avatar name={user.display_name || user.username || home.title} src={user.avatar_url} size={46} identityFallback />
                  <div><h1>{home.title.trim() || '我的主页'}</h1>{home.bio.trim() && <p>{home.bio}</p>}</div>
                  {onOpenProfile && !annotating && <>
                    <ChevronRight className="cc-personal-profile-chevron" size={18} aria-hidden="true" />
                    <button type="button" className="cc-personal-profile-open" aria-label="查看个人资料"
                      aria-haspopup="dialog" title="查看个人资料" onClick={event => {
                        event.currentTarget.focus({ preventScroll: true });
                        onOpenProfile();
                      }} />
                  </>}
                  {annotationAnchor('工作台名称和简介')}
                </div>
                {showSettingsRefresh && <button type="button" className="cc-personal-icon-btn cc-personal-settings-refresh"
                  aria-label={settingsRefreshLabel} title={settingsRefreshLabel} disabled={settingsLoading} onClick={onRetrySettings}>
                  <RefreshCw size={16} className={settingsLoading ? 'cc-spin' : undefined} aria-hidden="true" />
                </button>}
              </div>
              {!tide && <div className="cc-personal-assistant" aria-label="助手" role="group">
                {selectedAgent ? <div className="cc-personal-assistant-selector">
                  <button type="button" className="cc-personal-assistant-identity cc-personal-assistant-details" aria-haspopup="dialog"
                    aria-label={`${isOwnedAgent(selectedAgent) ? '管理' : '查看资料'} ${agentName(selectedAgent)}`}
                    title={agentName(selectedAgent)} onClick={openAssistantDetails}>
                    <span aria-hidden="true"><Avatar name={agentName(selectedAgent)} src={selectedAgent.avatar_url} size={38} isBot /></span>
                    <span className="cc-personal-assistant-copy"><strong>{agentName(selectedAgent)}</strong><small>{agentRelation(selectedAgent)}</small></span>
                  </button>
                  <CustomSelect iconOnly ariaLabel="切换助手" selectedLabelTitle="切换助手" listboxAriaLabel="助手列表"
                    className="cc-personal-assistant-select" triggerClassName="cc-personal-assistant-toggle"
                    menuClassName="cc-personal-assistant-options" menuMinWidth={188}
                    value={agentId(selectedAgent)} onValueChange={selectAgent} disabled={opening}>
                    {agents.map(agent => <option key={agentId(agent)} value={agentId(agent)}
                      data-title={agentName(agent)} data-description={agentRelation(agent)}>
                      {agentName(agent)}
                    </option>)}
                  </CustomSelect>
                </div> : <div className="cc-personal-assistant-identity">
                  <Bot size={26} aria-hidden="true" />
                  <span className="cc-personal-assistant-copy"><strong>助手</strong>
                    {agentError ? <small>暂时无法读取助手</small> : agents && <small>还没有助手</small>}
                  </span>
                </div>}
                <button type="button" className="oc-btn oc-btn-primary" disabled={(!agents && !agentError) || opening}
                  onClick={findAssistant}>{assistantAction}</button>
                {annotationAnchor('助手入口')}
              </div>}
            </section>
            {tide && <TideFolders state={archive} items={[...displayed.filter(includeItem), ...(apps.shared || []).filter(isFavorite)]} selected={selected}
              candidates={editing || loading ? [] : results.filter(item => !item.shared).map(withCollection)} onMoved={moved}/>}
            {visibleSections.length > 0 && <div className="cc-personal-discovery">
              <div className="cc-personal-categories" role="group" aria-label={searching ? '搜索范围' : '内容分类'}>
                {categories.map(({ id, label, Icon }) => <button type="button" key={id}
                  ref={category.id === id ? categoryButtonRef : undefined} aria-pressed={category.id === id}
                  aria-controls="cc-personal-category-items" onClick={() => pickCategory(id)}>
                  <Icon size={15} aria-hidden="true" />{tide && id === 'app' ? '造物' : tide && id === 'recent' ? '全部' : label}
                </button>)}
              </div>
              <div className="cc-personal-searchbox" role="search">
                <Search size={17} aria-hidden="true" />
                <input ref={searchRef} type="search" data-cc-input-feedback="off" data-cc-focus-group="true"
                  aria-label="搜索个人工作台" value={query} onChange={event => changeQuery(event.target.value)}
                  placeholder="搜索成果名称或会话" />
                {query && <button type="button" className="cc-personal-icon-btn" aria-label="清除搜索"
                  onClick={() => { changeQuery(''); searchRef.current?.focus(); }}><X size={15} aria-hidden="true" /></button>}
              </div>
              {!editing && !selecting && (tide ? resultItems.length > 0 : !readOnly && resultItems.some(item => item.section === 'image' || item.section === 'file'))
                && <button type="button" className="cc-personal-icon-btn cc-personal-select-items"
                  title="多选" aria-label={tide ? '多选' : '多选图片和文件'} disabled={savingFavorites} onClick={() => setSelected([])}>
                  <ListChecks size={17} aria-hidden="true" />{tide && '多选'}
                </button>}
              {annotationAnchor('分类与搜索')}
            </div>}
            {showIntro && !tide && !editing && <section className="cc-personal-intro" aria-label="个人工作台引导">
              <div><strong>你的工作台</strong><p>会话里的图片、文件和你创建的应用会自动汇集到这里。</p></div>
              <button type="button" className="oc-btn oc-btn-default" onClick={() => {
                setShowIntro(false);
                if (guidedVisit) onFinishGuide?.();
              }}>知道了</button>
            </section>}
            {visibleSections.length > 0 && <section key={tide ? category.id + ":" + archive.active : undefined} id="cc-personal-category-items" className="cc-personal-library" aria-label={searching ? '搜索结果' : category.label}>
              <BatchBar>{selecting && <div className="cc-personal-batch">
                <span role="status">已选 {selected.length} 项</span>
                <div className="cc-personal-controls">
                  <button ref={batchCancelRef} type="button" className="oc-btn oc-btn-default" disabled={savingFavorites} onClick={endSelection}>退出多选</button>
                  {tide && archive.folders.length > 0 && <select className="tide-batch-move" aria-label="移动所选项目" value=""
                    disabled={savingFavorites || !selected.length || selection.length !== selected.length}
                    onChange={e => { if (archive.move(selected, Number(e.target.value))) endSelection(); }}>
                    <option disabled value="">移动到…</option>
                    <option value={-1}>未归档</option>
                    {archive.folders.map((f,i) => <option key={i} value={i}>{f.name}</option>)}
                  </select>}
                  {tide && <button type="button" className="oc-btn oc-btn-primary"
                    disabled={savingFavorites || !selection.length || selection.length !== selected.length}
                    onClick={() => { if (archive.group(selection)) { resetResults(); categoryButtonRef.current?.focus({preventScroll:true}); } }}>
                    归为文件夹
                  </button>}
                  {!readOnly && mediaOnly && <button type="button" className={tide ? 'oc-btn oc-btn-default' : 'oc-btn oc-btn-primary'} disabled={savingFavorites || !selected.length}
                    onClick={() => saveFavorites(selected, category.id === 'favorites')}>
                    {savingFavorites ? '正在更新…' : category.id === 'favorites' ? '取消收藏' : '收藏所选'}
                  </button>}
                </div>
              </div>}</BatchBar>
              {missingFavorites && <div className="cc-personal-results-note" role="status">
                <span>暂时无法同步图片和文件收藏。</span>
                <button type="button" className="oc-btn oc-btn-default" onClick={onRetrySettings}>重试</button>
              </div>}
              {!loading && incomplete && <div className="cc-personal-results-note" role="status">
                <span>{tide ? vaultIssue(readApps && apps.incomplete, apps.failed, readFiles && files.incomplete)
                  : resultItems.length ? '部分内容未能刷新，结果可能不完整。' : '暂时无法读取内容。'}</span>
                <button type="button" className="oc-btn oc-btn-default" onClick={retry}>重试</button>
              </div>}
              {resultItems.length > 0 && <ul data-mixed={mixedGrid || undefined} className={`cc-personal-items is-${gridLayout ? 'grid' : 'list'}${searching ? ' is-search-results' : ''}`}>
                {resultItems.map(renderItem)}
              </ul>}
              {!resultItems.length && !hasMoreFiles && !loading && !incomplete && !missingFavorites && <div className="cc-personal-empty">
                <p>{searching ? '没有找到匹配的成果。' : category.empty}</p>
                {searching && category.id !== allSearchCategory.id && <button type="button" className="oc-btn oc-btn-default"
                  onClick={() => pickCategory(allSearchCategory.id)}>搜索全部</button>}
              </div>}
              {!resultItems.length && loading && <LoadingState compact kind="tasks"
                label={loadingFavorites ? '正在读取收藏' : searching ? '正在查找成果' : '正在读取内容'} />}
              {canLoadMore && resultItems.length < maxVisible &&
                <button type="button" className="oc-btn oc-btn-default" onClick={more}>加载更多</button>}
              {(nextVisible > maxVisible || hasMoreFiles) && <div ref={moreResultsRef} className="cc-personal-result-sentinel" aria-hidden="true" />}
              {!resultItems.length && annotationAnchor(`${category.label}的内容区`)}
            </section>}
          </div>
          {chatOpen && <div className="cc-personal-editor" ref={chatRegionRef}>
            <RecoverableChunkErrorBoundary fallback={
              <div className="cc-personal-panel">
                <p role="alert">编辑面板加载失败，请保存当前内容后刷新页面。</p>
                {annotations.map(note => <p key={note.key}>{note.body}</p>)}
                <button type="button" className="oc-btn oc-btn-default" onClick={() => setChatOpen(false)}>关闭</button>
              </div>
            }>
              <Suspense fallback={<LoadingState kind="apps" label="正在打开工作台编辑" />}>
                <PersonalWorkbenchChat agent={editorAgent || agents?.find(isOwnedAgent)} app={app} items={editItems} annotations={annotations}
                  onApply={applyAgentEdit} onPreview={previewAgentEdit} onClose={closeEditChat} onManual={openManualEdit} onAddAssistant={onAddAssistant}
                  onRemoveAnnotation={key => setAnnotations(current => current.filter(note => note.key !== key))}
                  onClearAnnotations={keys => setAnnotations(current => current.filter(note => !keys.includes(note.key)))} />
              </Suspense>
            </RecoverableChunkErrorBoundary>
          </div>}
          {editing && <div className="cc-personal-editor">
              <form className="cc-personal-panel" onSubmit={event => { event.preventDefault(); if (!draftConflict) void save(pending.revision); }}>
                <h2>编辑工作台</h2>
                {draftChanged && <p role="status">{draftStored ? '草稿已暂存' : '暂存失败，请先保存应用。'}</p>}
                {draftConflict && <div className="cc-personal-conflict" role="status">
                  <p>工作台已有更新的版本。你可以继续用这里的草稿，或返回最新版本。</p>
                  <div className="cc-personal-controls">
                    <button type="button" className="oc-btn oc-btn-default" onClick={discardDraft} disabled={saving}>采用最新版本</button>
                    <button type="button" className="oc-btn oc-btn-default" onClick={replaceVersion} disabled={saving || !home.title.trim()}>用草稿保存</button>
                  </div>
                </div>}
                <label>应用标题<input required disabled={saving} maxLength={60} value={home.title} onChange={event => edit({ title: event.target.value })} /></label>
                <label>个人简介<textarea rows={3} disabled={saving} maxLength={240} value={home.bio} onChange={event => edit({ bio: event.target.value })} placeholder="写一句话介绍自己" /></label>
                <fieldset><legend>图片和应用版式</legend><div className="cc-personal-controls">
                  {layouts.map(({ id, label, Icon }) => <button key={id} type="button" className="oc-btn oc-btn-default" disabled={saving} aria-pressed={home.layout === id} onClick={() => edit({ layout: id })}><Icon size={15} />{label}</button>)}
                </div></fieldset>
                <fieldset><legend>应用模块</legend>
                  <ul className="cc-personal-modules">
                    {[...home.modules, ...sections.map(section => section.id).filter(id => !home.modules.includes(id))].map(id => {
                      const index = home.modules.indexOf(id);
                      const reorder = direction => {
                        const modules = [...home.modules];
                        [modules[index], modules[index + direction]] = [modules[index + direction], modules[index]];
                        edit({ modules });
                      };
                      return <li key={id}>
                        <label><input type="checkbox" checked={index >= 0} disabled={saving}
                          onChange={event => edit({ modules: event.target.checked ? [...home.modules, id] : home.modules.filter(module => module !== id) })} />
                          {workbenchModuleNames[id]}
                        </label>
                        {index >= 0 && <div className="cc-personal-controls">
                          <button type="button" className="cc-personal-icon-btn" aria-label={`上移${workbenchModuleNames[id]}`} disabled={saving || index === 0} onClick={() => reorder(-1)}><ArrowUp size={15} /></button>
                          <button type="button" className="cc-personal-icon-btn" aria-label={`下移${workbenchModuleNames[id]}`} disabled={saving || index === home.modules.length - 1} onClick={() => reorder(1)}><ArrowDown size={15} /></button>
                        </div>}
                      </li>;
                    })}
                  </ul>
                </fieldset>
                {home.modules.includes('shortcuts') && <fieldset><legend>常用工具</legend>
                  <label>添加应用<select value="" disabled={saving || apps.loading || home.shortcuts.length >= 8}
                    onChange={event => { if (event.target.value) edit({ shortcuts: [...home.shortcuts, event.target.value] }); }}>
                    <option value="">{apps.loading ? '正在读取应用…' : '选择一个应用'}</option>
                    {apps.items.filter(item => !home.shortcuts.includes(item.id)).map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
                  </select></label>
                  <ul className="cc-personal-modules">
                    {home.shortcuts.map(id => <li key={id}>
                      <span>{apps.items.find(item => item.id === id)?.title || '应用暂不可用'}</span>
                      <button type="button" className="oc-btn oc-btn-default" disabled={saving}
                        onClick={() => edit({ shortcuts: home.shortcuts.filter(shortcut => shortcut !== id) })}>移除</button>
                    </li>)}
                  </ul>
                </fieldset>}
                {hidden.length > 0 && <details className="cc-personal-hidden">
                  <summary>已隐藏的内容（{hidden.length}）</summary>
                  <ul>{hidden.map(item => <li key={item.id}><span>{item.title}</span>
                    <button type="button" className="oc-btn oc-btn-default" disabled={saving}
                      onClick={() => edit({ hiddenIds: home.hiddenIds.filter(id => id !== item.id) })}
                      aria-label={`恢复显示 ${item.title}`}>恢复</button>
                  </li>)}</ul>
                </details>}
                <div className="cc-personal-actions">
                  <button type="button" className="oc-btn oc-btn-default" onClick={discardDraft} disabled={saving}>取消编辑</button>
                  <button type="submit" className="oc-btn oc-btn-primary" disabled={saving || !draftChanged || draftConflict || !home.title.trim()}>{saving ? '正在保存…' : '保存修改'}</button>
                </div>
                <button type="button" className="cc-personal-export-action" disabled={saving || files.loading || apps.loading}
                  onClick={() => setExportPreview(renderHomeHTML({ ...home, title: home.title.trim() || saved.title, items: displayed }))}>
                  <Download size={15} aria-hidden="true" /> 导出内容清单
                </button>
              </form>
          </div>}
        </div>
      </>}
      {galleryIndex >= 0 && <ImageGalleryPreview item={galleryItems[galleryIndex]} index={galleryIndex} items={galleryItems}
        status={loading ? '正在读取更多图片…' : incomplete ? '部分图片未能加载' : ''} triggerRef={imageTriggerRef}
        onClose={closePreview} onChange={index => {
          const { id } = galleryItems[index];
          if (previewEntry.current) previewEntry.current.id = id;
          setGallery(id);
        }} />}
      {profileAgent && createPortal(<AgentProfileView agent={profileAgent} returnFocusRef={profileTriggerRef}
        onClose={() => setProfileAgent(null)} onBack={() => setProfileAgent(null)} />, document.body)}
      {capture && <GatewayAnnotationPopover textOnlyMode capture={capture} onCancel={cancelCapture}
        onSubmit={(_, body) => {
          setAnnotations(current => [...current, { key: crypto.randomUUID(), label: capture.target.text, targetId: capture.targetId, body }]);
          setCapture(null);
          setAnnotating(false);
          if (!chatOpen) openEditChat();
        }} />}
    </div>
  </Root>;
}
