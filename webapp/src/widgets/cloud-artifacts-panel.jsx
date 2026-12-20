import { startAppHandoff, HANDOFF_LABELS, claimHandoffRequest } from '../utils/app-handoff';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import '../styles/file-annotations.css';
import './gateway-annotation-popover.css';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  Maximize2,
  Minimize2,
  Check,
  Pencil,
  Image as ImageIcon,
  ListFilter,
  Share2,
  RotateCcw,
  Tag,
  Upload,
  Trash2,
  Users,
} from 'lucide-react';
import { Cloud, Copy, Download, ExternalLink, FileText, History, MoreHorizontal, Plus, RefreshCw, X } from './desktop-icons';
import { api, resolveMediaURL } from '../api';
import { getAuthRevision, getToken } from '../auth-session';
import { trackBetaOpsClick, useBetaOpsPage } from '../utils/beta-ops';
import { normalizeArtifactOpenBinding, artifactOpenBindingUsable } from '../gateway-annotations';
import { gatewayAppAllowsBindingOrigin } from '../utils/gateway-app-origin';
import { isBlankEmbeddedCrop, screenshotWarnings } from '../utils/gateway-annotation-screenshots';
import { gatewayApplicationShareURL } from '../artifact-preview-coordinator';
import { buildArtifactV2HandoffURL, normalizeArtifactV2Domain } from '../utils/artifact-v2';
import { readUiBridgeMotionMode, writeUiBridgeMotionMode } from '../utils/artifact-v2-ui-bridge';
import { useFeedback } from '../components/feedback-system';
import { useDetachSessionConfirm } from './detach-session-confirm';
import useDialogBehavior from '../utils/use-dialog-behavior';
import positionAnnotationComposer from '../utils/position-annotation-composer';
import { previewFileDescriptor } from './chat-message';
import PwaDownloadLink from './pwa-download-link';
import LoadingState from './loading-state';
import SlidingSegments from './sliding-segments';
import { artifactReviewURL } from './artifact-annotation-permissions';
import ArtifactV2GrantControl from './artifact-v2-grant-control';
import ArtifactV2UiBridgeCapsule from './artifact-v2-ui-bridge-capsule';

const V2_UI_BRIDGE_CAPSULE_GRACE_MS = 1500;

const CLOUD_ARTIFACTS_CHANGED_EVENT = 'cc:cloud-artifacts-changed';
const FILTER_POPOVER_GAP = 8;
const FILTER_POPOVER_GUTTER = 8;
const FILTER_POPOVER_MAX_HEIGHT = 480;
const FILTER_POPOVER_WIDTH = 240;

function notifyArtifactsChanged(agentUid) {
  window.dispatchEvent(new CustomEvent(CLOUD_ARTIFACTS_CHANGED_EVENT, {
    detail: { agentUid: Number(agentUid) || 0 },
  }));
}

const ARTIFACT_UPDATED_AT_FORMATTER = typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function'
  ? new Intl.DateTimeFormat('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
  : null;

function formatUpdatedAt(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return ARTIFACT_UPDATED_AT_FORMATTER
    ? ARTIFACT_UPDATED_AT_FORMATTER.format(date)
    : date.toLocaleString();
}

function artifactMeta(artifact) {
  const items = [artifact.kind === 'mini_app' ? '小应用' : '网页'];
  if (artifact.publish_version) items.push('发布 v' + artifact.publish_version);
  const creatorType = String(artifact.creator_type || '').trim();
  const creatorName = String(artifact.creator_name || '').trim();
  const uploaderName = String(artifact.uploader_name || '').trim();
  if (creatorType === 'unknown') {
    items.push('来源未知');
  } else if (creatorType === 'agent') {
    const agentName = creatorName || String(artifact.agent_name || '').trim();
    items.push(`${agentName || 'Agent'} 生成`);
  } else if (creatorType === 'user') {
    items.push(creatorName || uploaderName || '上传用户未知');
  } else if (creatorName) {
    items.push(creatorName);
  } else if (uploaderName) {
    items.push(uploaderName);
  } else {
    items.push('上传用户未知');
  }
  if (artifact.source_title) items.push(artifact.source_title);
  const time = formatUpdatedAt(artifact.status === 'deleted' ? artifact.deleted_at : artifact.updated_at);
  if (time) items.push(artifact.status === 'deleted' ? '删除于 ' + time : time);
  return items;
}

function publishArtifactKind(file) {
  const name = String(file?.name || '').toLowerCase();
  if (name.endsWith('.html') || name.endsWith('.htm')) return 'html';
  if (name.endsWith('.zip')) return 'mini_app';
  return '';
}

function publishArtifactTitle(file) {
  return String(file?.name || '新成果').replace(/\.(?:html?|zip)$/i, '') || '新成果';
}

function fileExtension(file) {
  const value = String(file?.name || file?.url || '').split(/[?#]/, 1)[0];
  const extension = value.includes('.') ? value.slice(value.lastIndexOf('.') + 1) : '';
  return extension ? extension.toUpperCase() : '文件';
}

const IMAGE_FILE_EXTENSIONS = new Set(['AVIF', 'BMP', 'GIF', 'HEIC', 'JPEG', 'JPG', 'PNG', 'SVG', 'WEBP']);

function isImageFile(file) {
  const type = String(file?.type || '').trim().toLowerCase();
  const mime = String(file?.mime_type || file?.mime || file?.content_type || '')
    .split(';', 1)[0]
    .trim()
    .toLowerCase();
  const name = String(file?.name || file?.url || '').split(/[?#]/, 1)[0];
  const extension = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toUpperCase() : '';
  const url = String(file?.url || '').split(/[?#]/, 1)[0];
  return type === 'image'
    || mime.startsWith('image/')
    || IMAGE_FILE_EXTENSIONS.has(extension)
    || /\/uploads\/images\//.test(url);
}

function formatFileSize(bytes) {
  const size = Number(bytes || 0);
  if (size <= 0) return '';
  if (size < 1024) return size + ' B';
  if (size < 1024 * 1024) return (size / 1024).toFixed(1) + ' KB';
  return (size / (1024 * 1024)).toFixed(1) + ' MB';
}

function fileMeta(file) {
  const items = [{ key: 'type', value: isImageFile(file) ? '图片' : fileExtension(file) }];
  const size = formatFileSize(file.size);
  if (size) items.push({ key: 'size', value: size });
  if (file.topic_name) items.push({ key: 'source', value: file.topic_name });
  const time = formatUpdatedAt(file.created_at);
  if (time) items.push({ key: 'time', value: time });
  return items;
}

function fileTimestamp(file) {
  const value = Date.parse(String(file?.created_at || ''));
  return Number.isFinite(value) ? value : 0;
}

function sortFilesByTime(files) {
  return [...files].sort((left, right) => {
    const timeDelta = fileTimestamp(right) - fileTimestamp(left);
    if (timeDelta !== 0) return timeDelta;
    const messageDelta = Number(right?.message_id || 0) - Number(left?.message_id || 0);
    if (messageDelta !== 0) return messageDelta;
    return Number(left?.block_index || 0) - Number(right?.block_index || 0);
  });
}

function artifactTagList(artifact) {
  return Array.isArray(artifact?.tags) ? artifact.tags : [];
}

const PANEL_TAB_META = {
  files: { title: '文件', loadingLabel: '正在读取文件', errorFallback: '聊天文件读取失败', emptyText: '当前聊天还没有文件' },
  gateway: { title: '应用', loadingLabel: '正在读取应用', errorFallback: '应用清单读取失败', emptyText: '你还没有发布应用。' },
  artifact_v2: { title: 'New Artifacts', loadingLabel: '正在读取应用', errorFallback: '应用清单读取失败', emptyText: '暂无可见的新版 Artifact。' },
  active: { title: '旧版应用', loadingLabel: '正在读取成果', errorFallback: '成果读取失败', emptyText: '这个 Agent 还没有共享成果' },
  deleted: { title: '回收站', loadingLabel: '正在读取成果', errorFallback: '成果读取失败', emptyText: '回收站是空的' },
};

function ArtifactV2PreviewActions({ preview, title, topicId, isActive, onRefresh, onOpenNewTab }) {
  if (!preview) return null;
  return (
    <>
      <ArtifactV2GrantControl
        appId={preview.id}
        topicId={topicId}
        isActive={isActive}
        reloadKey={preview.reloadKey}
      />
      <button type="button" className="v3-tool" onClick={onRefresh} aria-label="刷新应用" title="刷新应用">
        <RefreshCw size={16} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="v3-tool"
        aria-label={`在新页面打开 ${title}`}
        title="新页面打开"
        onClick={onOpenNewTab}
      >
        <ExternalLink size={16} aria-hidden="true" />
      </button>
    </>
  );
}

function ArtifactV2TabBody({ preview, title, apps, onOpenApp, frameRef, capsule }) {
  if (preview) {
    return (
      <div
        className="cloud-artifacts-v2-viewer"
        style={{ position: 'relative', display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}
      >
        {capsule}
        <iframe
          ref={frameRef}
          className="cloud-artifacts-v2-frame"
          key={preview.reloadKey}
          src={preview.handoffURL}
          title={title}
          sandbox="allow-scripts allow-forms allow-same-origin allow-popups allow-modals allow-downloads"
          style={{ flex: 1, width: '100%', border: 0, background: '#fff' }}
        />
      </div>
    );
  }
  if (!Array.isArray(apps) || apps.length === 0) return null;
  return (
    <div className="cloud-artifacts-list cloud-artifacts-v2-list">
      {apps.map((app) => {
        const appTitle = String(app?.title || app?.slug || app?.id || '').trim();
        const visibility = String(app?.visibility || '').trim();
        return (
          <article className="cloud-artifact-item" key={app?.id || app?.slug || app?.url}>
            <button
              type="button"
              className="cloud-artifact-main"
              onClick={() => onOpenApp(app)}
              aria-label={`Open ${appTitle}`}
            >
              <span className="cloud-artifact-kind-icon application" aria-hidden="true">
                <Cloud size={22} />
              </span>
              <div className="cloud-artifact-copy">
                <h4>{appTitle}</h4>
                <p>
                  {app?.slug && <span>{app.slug}</span>}
                  {visibility && <span>{visibility}</span>}
                </p>
              </div>
            </button>
          </article>
        );
      })}
    </div>
  );
}

export default function CloudArtifactsPanel({
  agentUid,
  topicId,
  initialTab = 'files',
  initialApp,
  isActive = true,
  tab: controlledTab,
  onTabChange,
  onClose,
  onPreviewArtifact,
  onPreviewFile,
  onGatewayFrameChange,
  gatewaySidebarOpenSampler,
  artifactV2Enabled = false,
  artifactV2AppDomain = '',
  artifactV2SidebarSampler,
  artifactV2UiBridgeHostRef,
  artifactV2UiBridgeHost = null,
  botDisplayName = '',
  initialArtifactV2 = null,
  onArtifactV2Closed,
  workspaceFullscreen = false,
  onToggleWorkspaceFullscreen,
  onWorkspacePreviewChange,
  onGatewayAnnotationMode,
  onGatewayAnnotationState,
  onStartAnnotation,
  onApplicationOpened,
  onApplicationClosed,
  annotationCapture,
  canLeaveApp,
  onAnnotationSubmit,
  onAnnotationScreenshot,
  onAnnotationCancel,
}) {
  const feedback = useFeedback();
  // Opening an application in its own tab leaves the conversation behind, so
  // every entrance to that path asks first.
  const { requestDetach, dialog: detachDialog } = useDetachSessionConfirm();
  const allowedInitialTabs = artifactV2Enabled
    ? ['active', 'deleted', 'files', 'gateway', 'artifact_v2']
    : ['active', 'deleted', 'files', 'gateway'];
  const normalizedInitialTab = allowedInitialTabs.includes(initialTab)
    ? initialTab
    : 'files';
  const defaultTab = topicId ? 'files' : 'gateway';
  const safeInitialTab = !topicId && normalizedInitialTab === 'files' ? defaultTab : normalizedInitialTab;
  const [localTab, setLocalTab] = useState(safeInitialTab);
  const requestedTab = controlledTab ?? localTab;
  const effectiveRequestedTab = !artifactV2Enabled && requestedTab === 'artifact_v2' ? defaultTab : requestedTab;
  const tab = !topicId && effectiveRequestedTab === 'files' ? defaultTab : effectiveRequestedTab;
  useBetaOpsPage(isActive ? 'artifact' : null, agentUid);
  const [artifacts, setArtifacts] = useState([]);
  const [files, setFiles] = useState([]);
  const [gatewayApps, setGatewayApps] = useState([]);
  const [gatewayPreview, setGatewayPreview] = useState(null);
  const [v2Apps, setV2Apps] = useState([]);
  const [v2Preview, setV2Preview] = useState(null);
  const v2PreviewRef = useRef(null);
  const v2ReloadKeyRef = useRef(0);
  const consumedInitialV2Ref = useRef(null);
  const [v2FrameEl, setV2FrameEl] = useState(null);
  const resolvedV2BridgeHost = artifactV2UiBridgeHost || artifactV2UiBridgeHostRef?.current || null;
  const [v2BridgeMotionMode, setV2BridgeMotionMode] = useState(() => (
    resolvedV2BridgeHost?.motionMode || readUiBridgeMotionMode()
  ));
  const [v2CapsuleVisible, setV2CapsuleVisible] = useState(false);
  const v2CapsuleGraceTimerRef = useRef(null);
  const botDisplayNameRef = useRef(botDisplayName);
  botDisplayNameRef.current = botDisplayName;
  const isGatewayPreviewOpen = tab === 'gateway' && Boolean(gatewayPreview);
  const isArtifactV2PreviewOpen = artifactV2Enabled && tab === 'artifact_v2' && Boolean(v2Preview);
  const isAppPreviewOpen = isGatewayPreviewOpen || isArtifactV2PreviewOpen;
  // App tabs expose focus mode only while an app iframe is open. The other
  // cloud tabs are themselves workspace content and can always be expanded.
  const workspacePreviewActive = tab === 'gateway' || tab === 'artifact_v2'
    ? isAppPreviewOpen
    : Boolean(onToggleWorkspaceFullscreen);
  const workspaceFullscreenLabel = isAppPreviewOpen
    ? '应用'
    : '云内容';
  useEffect(() => {
    onWorkspacePreviewChange?.(workspacePreviewActive);
  }, [workspacePreviewActive, onWorkspacePreviewChange]);
  // Annotation mode state lives here, not in the viewer chrome, so the
  // toolbar re-renders without touching the cross-origin iframe subtree.
  const [gatewayAnnotationMode, setGatewayAnnotationMode] = useState('off');
  const [gatewayAnnotationCapabilityNote, setGatewayAnnotationCapabilityNote] = useState('');
  const [blockedAnnotation, setBlockedAnnotation] = useState(null);
  const [annotationAccess, setAnnotationAccess] = useState(null);
  const [annotationAccessSaving, setAnnotationAccessSaving] = useState(false);
  const [annotationAccessError, setAnnotationAccessError] = useState('');
  const annotationAccessRequest = useRef(0);
  useEffect(() => {
    const request = ++annotationAccessRequest.current;
    setBlockedAnnotation(null);
    setAnnotationAccess(null);
    setAnnotationAccessError('');
    setAnnotationAccessSaving(false);
    if (!isGatewayPreviewOpen || !api.getArtifactAnnotationAccess) return;
    api.getArtifactAnnotationAccess(gatewayPreview.id).then(access => {
      if (annotationAccessRequest.current === request) setAnnotationAccess(access);
    }).catch(() => {});
    return () => { annotationAccessRequest.current += 1; };
  }, [isGatewayPreviewOpen, gatewayPreview?.id, gatewayPreview?.bindingSignal]);

  const changeAnnotationAccess = async (change) => {
    const request = annotationAccessRequest.current;
    const mode = typeof change === 'string' ? change : null;
    setAnnotationAccessSaving(true);
    setAnnotationAccessError('');
    try {
      const result = mode
        ? await api.setArtifactAnnotationMode(gatewayPreview.id, mode)
        : await api.setArtifactAnnotationAccess(gatewayPreview.id, change.uid, !change.granted);
      if (annotationAccessRequest.current !== request) return;
      setAnnotationAccess(current => mode
        ? { ...current, mode: result.mode }
        : { ...current, friends: current.friends.map(item => (
          item.uid === change.uid ? { ...item, granted: result.granted === true } : item
        )) });
    } catch {
      if (annotationAccessRequest.current === request) setAnnotationAccessError('保存失败，请重试。');
    } finally {
      if (annotationAccessRequest.current === request) setAnnotationAccessSaving(false);
    }
  };
  const [annotationStarting, setAnnotationStarting] = useState(false);
  const annotationStartingRef = useRef(false);
  const modeSyncRef = useRef(null);
  const gatewayLaunchSequenceRef = useRef(0);
  const consumedInitialAppRef = useRef(null);
  // Which conversation this panel instance is showing. The application is only
  // closed when this changes, not when the panel receives its first props.
  const previousTopicIdRef = useRef(topicId);
  const [viewerRelation, setViewerRelation] = useState('');
  const [canPublish, setCanPublish] = useState(false);
  const [tagCounts, setTagCounts] = useState([]);
  const [selectedTags, setSelectedTags] = useState([]);
  const [tagEditorID, setTagEditorID] = useState('');
  const [pendingTagID, setPendingTagID] = useState('');
  const tagCountsRequestSeqRef = useRef(0);
  const [confirmTag, setConfirmTag] = useState(null);
  const [renamingTag, setRenamingTag] = useState(null);
  const [renamingDraft, setRenamingDraft] = useState('');
  const [pendingGlobalTag, setPendingGlobalTag] = useState('');
  const gatewayBindingControllerRef = useRef(null);
  const gatewayOpenRef = useRef(null);
  const gatewayOpenSequenceRef = useRef(0);
  // Bumped on every (re)open, and used as the frame's React key. Re-assigning the
  // same `src` leaves the existing document in place, so a republished application
  // would keep showing what it served the first time; remounting fetches it anew.
  const gatewayReloadKeyRef = useRef(0);
  // Mirrors `gatewayPreview` for the open path, which runs outside render.
  const gatewayPreviewRef = useRef(null);
  // The address the frame is currently showing.
  const gatewayFrameURLRef = useRef('');
  // The live frame element, read at load time instead of from the event object.
  const gatewayFrameElementRef = useRef(null);
  const gatewayLoadedFrameRef = useRef(null);
  const frameChangeRef = useRef(onGatewayFrameChange);
  frameChangeRef.current = onGatewayFrameChange;
  const beforeLeavingApp = useCallback(async (leave) => {
    const allowed = canLeaveApp?.(topicId) ?? true;
    if (allowed === true || await allowed) return leave();
  }, [canLeaveApp, topicId]);
  const closePanel = useCallback(() => beforeLeavingApp(onClose), [beforeLeavingApp, onClose]);
  useLayoutEffect(() => {
    if (!gatewaySidebarOpenSampler || !isActive || tab !== 'gateway') return undefined;
    const sample = () => {
      const preview = gatewayPreviewRef.current;
      const binding = gatewayOpenRef.current;
      const frame = gatewayFrameElementRef.current;
      if (!preview || preview.visitor || preview.bindingSignal?.aborted || preview.openBinding !== binding
        || !frame || gatewayLoadedFrameRef.current !== frame
        || preview.authRevision !== getAuthRevision() || preview.authToken !== (getToken() || '')
        || !artifactOpenBindingUsable(binding) || binding.topic_id !== String(topicId || '')) return null;
      return binding.open_ref;
    };
    gatewaySidebarOpenSampler.current = sample;
    return () => {
      if (gatewaySidebarOpenSampler.current === sample) gatewaySidebarOpenSampler.current = null;
    };
  }, [gatewaySidebarOpenSampler, isActive, tab, topicId]);
  useLayoutEffect(() => {
    if (!artifactV2SidebarSampler || !artifactV2Enabled || !isActive || tab !== 'artifact_v2') return undefined;
    const sample = () => {
      const preview = v2PreviewRef.current;
      return preview && preview.id ? preview.id : null;
    };
    artifactV2SidebarSampler.current = sample;
    return () => {
      if (artifactV2SidebarSampler.current === sample) artifactV2SidebarSampler.current = null;
    };
  }, [artifactV2SidebarSampler, artifactV2Enabled, isActive, tab, topicId]);

  const clearV2CapsuleGraceTimer = useCallback(() => {
    if (v2CapsuleGraceTimerRef.current) {
      window.clearTimeout(v2CapsuleGraceTimerRef.current);
      v2CapsuleGraceTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    const host = artifactV2UiBridgeHost || artifactV2UiBridgeHostRef?.current || null;
    if (!host || !isActive || !isArtifactV2PreviewOpen) {
      clearV2CapsuleGraceTimer();
      setV2CapsuleVisible(false);
      return undefined;
    }
    const applySnapshot = (snapshot) => {
      if (!snapshot) return;
      if (snapshot.motionMode) setV2BridgeMotionMode(snapshot.motionMode);
      if (snapshot.activeOpCount > 0) {
        clearV2CapsuleGraceTimer();
        setV2CapsuleVisible(true);
        return;
      }
      if (
        snapshot.lastEvent === 'takeover'
        || snapshot.lastEvent === 'user_takeover'
        || snapshot.lastEvent === 'deactivated'
      ) {
        clearV2CapsuleGraceTimer();
        setV2CapsuleVisible(false);
        return;
      }
      if (snapshot.lastEvent === 'call_finished') {
        clearV2CapsuleGraceTimer();
        v2CapsuleGraceTimerRef.current = window.setTimeout(() => {
          v2CapsuleGraceTimerRef.current = null;
          setV2CapsuleVisible(false);
        }, V2_UI_BRIDGE_CAPSULE_GRACE_MS);
      }
    };
    if (typeof host.getState === 'function') {
      const initial = host.getState();
      if (initial?.motionMode) setV2BridgeMotionMode(initial.motionMode);
      setV2CapsuleVisible(Boolean(initial?.activeOpCount > 0));
    }
    const unsubscribe = typeof host.subscribe === 'function' ? host.subscribe(applySnapshot) : () => {};
    return () => {
      unsubscribe();
      clearV2CapsuleGraceTimer();
      setV2CapsuleVisible(false);
    };
  }, [artifactV2UiBridgeHost, artifactV2UiBridgeHostRef, clearV2CapsuleGraceTimer, isActive, isArtifactV2PreviewOpen]);

  useEffect(() => {
    const host = artifactV2UiBridgeHost || artifactV2UiBridgeHostRef?.current || null;
    if (
      !artifactV2Enabled
      || !isActive
      || tab !== 'artifact_v2'
      || !v2Preview?.id
      || !topicId
      || !v2FrameEl
      || !host
      || typeof api.requestArtifactV2OpenBinding !== 'function'
    ) {
      return undefined;
    }
    const controller = new AbortController();
    let cancelled = false;
    let issuedOpenRef = '';

    (async () => {
      try {
        const binding = await api.requestArtifactV2OpenBinding(v2Preview.id, topicId, {
          signal: controller.signal,
        });
        const openRef = typeof binding?.open_ref === 'string' ? binding.open_ref.trim() : '';
        if (cancelled || controller.signal.aborted) {
          if (openRef && typeof api.revokeArtifactOpenBinding === 'function') {
            void api.revokeArtifactOpenBinding(openRef).catch(() => {});
          }
          return;
        }
        issuedOpenRef = openRef;
        host.activate({
          frame: v2FrameEl,
          openBinding: binding,
          signal: controller.signal,
          actorLabel: botDisplayNameRef.current,
        });
      } catch {
        // Best-effort binding: V2 iframe stays usable even if topic has no active Bot.
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
      host.deactivate('v2_sidebar_detached');
      if (issuedOpenRef && typeof api.revokeArtifactOpenBinding === 'function') {
        void api.revokeArtifactOpenBinding(issuedOpenRef).catch(() => {});
      }
    };
  }, [
    artifactV2Enabled,
    artifactV2UiBridgeHost,
    artifactV2UiBridgeHostRef,
    isActive,
    tab,
    topicId,
    v2FrameEl,
    v2Preview?.id,
    v2Preview?.reloadKey,
  ]);

  const handleToggleV2MotionMode = useCallback(() => {
    const host = artifactV2UiBridgeHost || artifactV2UiBridgeHostRef?.current || null;
    const nextMode = v2BridgeMotionMode === 'fast' ? 'smooth' : 'fast';
    const applied = host && typeof host.setMotionMode === 'function'
      ? host.setMotionMode(nextMode)
      : writeUiBridgeMotionMode(nextMode);
    setV2BridgeMotionMode(applied);
  }, [artifactV2UiBridgeHost, artifactV2UiBridgeHostRef, v2BridgeMotionMode]);

  const handleTakeoverV2UiBridge = useCallback(() => {
    const host = artifactV2UiBridgeHost || artifactV2UiBridgeHostRef?.current || null;
    clearV2CapsuleGraceTimer();
    setV2CapsuleVisible(false);
    host?.takeover?.('user_takeover');
    feedback.notify('已接管页面控制权');
  }, [artifactV2UiBridgeHost, artifactV2UiBridgeHostRef, clearV2CapsuleGraceTimer, feedback]);
  const [gatewayRefreshing, setGatewayRefreshing] = useState(false);
  const [handoffState, setHandoffState] = useState('');
  const handoffStopRef = useRef(null);
  const liveHandoffRef = useRef(null);
  liveHandoffRef.current = isActive ? initialApp?.handoff : null;
  const stopHandoff = useCallback(() => {
    handoffStopRef.current?.();
    handoffStopRef.current = null;
  }, []);
  // Parking stops the command channel, not the resident application's work.
  useEffect(() => {
    stopHandoff();
    setHandoffState('');
    if (!isActive) {
      const preview = gatewayPreviewRef.current;
      if (preview?.handoff) {
        const { handoff: _discarded, ...navigation } = preview;
        gatewayPreviewRef.current = navigation;
        setGatewayPreview(navigation);
      }
    }
    return stopHandoff;
  }, [topicId, agentUid, isActive, initialApp?.handoff?.request_id, stopHandoff]);
  const beginFrameHandoff = useCallback((frame) => {
    stopHandoff();
    if (!isActive) return;
    const preview = gatewayPreviewRef.current;
    const request = preview?.handoff;
    if (!request || request.request_id !== liveHandoffRef.current?.request_id
      || preview.authRevision !== getAuthRevision() || preview.authToken !== (getToken() || '')) {
      setHandoffState(''); return;
    }
    if (preview.visitor) { setHandoffState('invalid'); return; }
    const key = `${agentUid}:${topicId}:${request.request_id}`;
    if (!claimHandoffRequest(key)) { setHandoffState('reloaded'); return; }
    handoffStopRef.current = startAppHandoff({ frame, url: preview.url,
      request, agentUid, topicId, onState: setHandoffState });
  }, [agentUid, topicId, isActive, stopHandoff]);
  const handoffFrameLoaded = (frame) => {
    gatewayLoadedFrameRef.current = frame;
    beginFrameHandoff(frame);
    reportLoadedFrame(frame);
  };
  function reportLoadedFrame(frame) {
    const preview = gatewayPreviewRef.current;
    if (!preview || preview.bindingSignal?.aborted || frame !== gatewayFrameElementRef.current) return;
    frameChangeRef.current?.({
      frame, url: preview.viewerURL || preview.url, artifact: preview.artifact,
      signal: preview.bindingSignal, openBinding: preview.openBinding,
      annotationApp: { appId: preview.id, title: preview.title || preview.id },
    });
  }
  // Parked frames do not fire load again. Reconnect the selected task to
  // its original open after the parent has reset the previous task's host.
  const hasFrameHost = Boolean(onGatewayFrameChange);
  useEffect(() => {
    if (!hasFrameHost) {
      setGatewayAnnotationMode('off');
      return;
    }
    const frame = gatewayLoadedFrameRef.current;
    if (!frame) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled && frame.isConnected) reportLoadedFrame(frame);
    });
    return () => { cancelled = true; };
  }, [hasFrameHost]);
  // A new command uses the resident document; its hello still waits for load.
  useEffect(() => {
    const frame = gatewayFrameElementRef.current;
    if (frame && gatewayLoadedFrameRef.current === frame) beginFrameHandoff(frame);
  }, [gatewayPreview?.handoff?.request_id, beginFrameHandoff]);

  const retireGatewayOpen = useCallback(() => {
    stopHandoff();
    ++gatewayOpenSequenceRef.current;
    gatewayBindingControllerRef.current?.abort();
    gatewayBindingControllerRef.current = null;
    const previous = gatewayOpenRef.current;
    gatewayOpenRef.current = null;
    if (previous?.open_ref) void api.revokeArtifactOpenBinding(previous.open_ref).catch(() => {});
  }, [stopHandoff]);
  const [fileCursor, setFileCursor] = useState({ beforeId: 0, beforeCreatedAt: '' });
  const [fileHasMore, setFileHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [copiedID, setCopiedID] = useState('');
  const [copiedShareID, setCopiedShareID] = useState('');
  const [pendingID, setPendingID] = useState('');
  const [confirmArtifact, setConfirmArtifact] = useState(null);
  const [confirmError, setConfirmError] = useState('');
  const [artifactScope, setArtifactScope] = useState('current');
  const requestSequenceRef = useRef(0);
  const failedFilePageRef = useRef(null);
  const publishInputRef = useRef(null);
  const headerRef = useRef(null);
  const overflowRef = useRef(null);
  const legacyReturnTabRef = useRef('gateway');

  const closeToolbarMenu = useCallback((restoreFocus = false) => {
    const menu = overflowRef.current;
    if (!menu?.open) return;
    menu.open = false;
    if (restoreFocus) menu.querySelector('summary')?.focus();
  }, []);

  useEffect(() => {
    closeToolbarMenu();
    if (!isActive) return undefined;
    const dismissOnOutsideClick = (event) => {
      if (!overflowRef.current?.contains(event.target)) closeToolbarMenu();
    };
    const dismissOnBlur = () => closeToolbarMenu();
    document.addEventListener('pointerdown', dismissOnOutsideClick);
    window.addEventListener('blur', dismissOnBlur);
    return () => {
      document.removeEventListener('pointerdown', dismissOnOutsideClick);
      window.removeEventListener('blur', dismissOnBlur);
    };
  }, [agentUid, closeToolbarMenu, isActive, tab, topicId, gatewayPreview?.id]);

  useEffect(() => {
    if (!copiedID) return undefined;
    const timer = window.setTimeout(() => setCopiedID(''), 1500);
    return () => window.clearTimeout(timer);
  }, [copiedID]);

  useEffect(() => {
    if (!copiedShareID) return undefined;
    const timer = window.setTimeout(() => setCopiedShareID(''), 1500);
    return () => window.clearTimeout(timer);
  }, [copiedShareID]);

  const returnToGatewayList = () => {
    retireGatewayOpen();
    onGatewayFrameChange?.(null);
    gatewayPreviewRef.current = null;
    setGatewayPreview(null);
    setGatewayAnnotationMode('off');
    setGatewayAnnotationCapabilityNote('');
    setError('');
    onApplicationClosed?.();
  };

  const returnToArtifactV2List = useCallback(() => {
    v2PreviewRef.current = null;
    setV2Preview(null);
    setError('');
    onArtifactV2Closed?.();
  }, [onArtifactV2Closed]);

  const openArtifactV2 = useCallback((app) => {
    if (!artifactV2Enabled) return;
    const slug = String(app?.slug || '').trim();
    const id = String(app?.id || slug).trim();
    const rawURL = String(app?.url || '').trim()
      || (slug ? `https://${slug}.${normalizeArtifactV2Domain(artifactV2AppDomain)}` : '');
    const handoffURL = buildArtifactV2HandoffURL(rawURL);
    if (!id || !rawURL || !handoffURL) return;
    v2ReloadKeyRef.current += 1;
    const nextPreview = {
      id,
      slug,
      title: String(app?.title || slug || id).trim(),
      url: rawURL,
      handoffURL,
      reloadKey: v2ReloadKeyRef.current,
    };
    v2PreviewRef.current = nextPreview;
    setV2Preview(nextPreview);
    setError('');
  }, [artifactV2AppDomain, artifactV2Enabled]);

  const openArtifactV2InNewTab = useCallback(() => {
    const current = v2PreviewRef.current;
    if (!current?.handoffURL) return;
    requestDetach(current, () => window.open(current.handoffURL, '_blank', 'noopener,noreferrer'));
  }, [requestDetach]);

  // The cloud picker can change the controlled tab without using selectTab.
  // Once approved, retire the binding along with the unmounted iframe.
  useEffect(() => {
    if (tab !== 'gateway' && gatewayPreviewRef.current) returnToGatewayList();
    if (tab !== 'artifact_v2' && v2PreviewRef.current) returnToArtifactV2List();
  }, [tab]);

  const focusHeaderNavigation = () => {
    window.requestAnimationFrame(() => {
      const header = headerRef.current;
      (header?.querySelector('[aria-selected="true"], .cloud-artifacts-gateway-heading > button')
        || header?.querySelector('[aria-label="关闭侧栏"]'))?.focus({ preventScroll: true });
    });
  };

  const selectTab = (nextTab) => {
    // 「文件」依赖 topicId；'gateway'（应用）是调用者自己（owner 维度）的应用
    // 清单，两者互不影响。
    if (nextTab === 'files' && !topicId) return;
    if (tab === 'gateway' && nextTab !== 'gateway') {
      returnToGatewayList();
    }
    if (tab === 'artifact_v2' && nextTab !== 'artifact_v2') {
      returnToArtifactV2List();
    }
    if (controlledTab == null) setLocalTab(nextTab);
    onTabChange?.(nextTab);
    if (nextTab !== tab) focusHeaderNavigation();
  };

  const loadContent = useCallback(async ({ append = false, beforeId = 0, beforeCreatedAt = '', retry = false } = {}) => {
    const requestID = requestSequenceRef.current + 1;
    requestSequenceRef.current = requestID;
    const isCurrentRequest = () => requestSequenceRef.current === requestID;
    const clearError = () => {
      failedFilePageRef.current = null;
      setError('');
    };
    setLoading(true);
    if (!retry) clearError();
    try {
      if (tab === 'files') {
        if (!topicId) {
          if (!isCurrentRequest()) return;
          setFiles([]);
          setFileCursor({ beforeId: 0, beforeCreatedAt: '' });
          setFileHasMore(false);
          setError('进入会话后才能查看历史文件');
          return;
        }
        const fileRequest = { beforeId, limit: 40 };
        if (beforeCreatedAt) fileRequest.beforeCreatedAt = beforeCreatedAt;
        const result = await api.getTopicFiles(topicId, fileRequest);
        if (!isCurrentRequest()) return;
        if (retry) clearError();
        const nextFiles = Array.isArray(result?.files) ? result.files : [];
        setFiles((current) => sortFilesByTime(append ? [...current, ...nextFiles] : nextFiles));
        setFileCursor({
          beforeId: Number(result?.next_before_id || 0),
          beforeCreatedAt: String(result?.next_before_created_at || ''),
        });
        setFileHasMore(Boolean(result?.has_more));
        return;
      }
      if (tab === 'artifact_v2') {
        if (!artifactV2Enabled || typeof api.listArtifactV2Apps !== 'function') {
          if (!isCurrentRequest()) return;
          setV2Apps([]);
          return;
        }
        const result = await api.listArtifactV2Apps();
        if (!isCurrentRequest()) return;
        if (retry) clearError();
        setV2Apps(Array.isArray(result?.apps) ? result.apps : []);
        return;
      }
      if (tab === 'gateway') {
        // The sidebar lists the conversation's Agent catalogue: the
        // applications that Agent published. The entry still belongs to the
        // person behind the Agent, so management follows the person while the
        // list follows the conversation.
        //
        // `names` labels each card with the Agent that published it and the
        // person who asked for it: the catalogue belongs to the person, but the
        // application does not therefore come from the conversation's Agent.
        const result = await api.listArtifactApps(agentUid, { names: true, agentCatalog: true });
        if (!isCurrentRequest()) return;
        if (retry) clearError();
        setGatewayApps(Array.isArray(result?.apps) ? result.apps : []);
        return;
      }
      const result = await api.getCloudArtifacts(agentUid, tab);
      if (!isCurrentRequest()) return;
      if (retry) clearError();
      setArtifacts(Array.isArray(result?.artifacts) ? result.artifacts : []);
      setViewerRelation(String(result?.viewer_relation || ''));
      setCanPublish(Boolean(result?.can_publish) && result?.publish_mode === 'immediate');
      api.getCloudArtifactTags(agentUid).then((tagResult) => {
        if (isCurrentRequest()) {
          setTagCounts(Array.isArray(tagResult?.tags) ? tagResult.tags : []);
        }
      }).catch(() => {
        // 标签计数加载失败不阻塞成果列表。
      });
    } catch (err) {
      if (!isCurrentRequest()) return;
      if (tab === 'files' && append) {
        failedFilePageRef.current = { append, beforeId, beforeCreatedAt };
      }
      const fallbackText = PANEL_TAB_META[tab]?.errorFallback || '成果读取失败';
      setError(err?.message === 'artifact_gateway_unavailable'
        ? '应用清单暂时不可用，请稍后重试'
        : err.message || fallbackText);
    } finally {
      if (isCurrentRequest()) setLoading(false);
    }
  }, [agentUid, artifactV2Enabled, tab, topicId]);

  // Opening a gateway application. The sidebar can always open the plain URL,
  // but then the application only ever sees a guest: the platform's login state
  // lives in storage on the platform origin, which the application's origin
  // cannot read. Asking the server for a one-time code first makes the gateway
  // set its session cookie during the open, so the application recognises the
  // visitor and knows which conversation they came from. If that request fails
  // for any reason we still open the plain URL, so the action never dead-ends.
  const openGatewayApp = useCallback(async (app, target = 'panel', { keepOnLaunchFailure = false, force = false } = {}) => {
    if (!app?.id || !app?.url) return;
    // A new tab opens the application's own address. That is the address to show,
    // to bookmark, and to hand to anyone else. Identity arrives on its own: the
    // platform signs a domain cookie the browser also sends to the gateway host,
    // so the gateway recognises the visitor without a one-shot launch code — which
    // is also why this path never has to touch the launch endpoint at all.
    if (target === 'window') {
      requestDetach(app, () => window.open(app.url, '_blank', 'noopener,noreferrer'));
      return;
    }
    if (!force) {
      const showing = gatewayPreviewRef.current;
      if (showing && gatewayFrameElementRef.current
        && String(showing.id) === String(app.id)
        && String(showing.url) === String(app.url)
        && showing.panelAgentUid === agentUid
        && String(showing.panelTopicId || '') === String(topicId || '')
        && showing.authRevision === getAuthRevision()
        && showing.authToken === (getToken() || '')) {
        const handoff = app.handoff === liveHandoffRef.current ? app.handoff : undefined;
        if (handoff !== showing.handoff) {
          const nextPreview = { ...showing, handoff };
          gatewayPreviewRef.current = nextPreview;
          setGatewayPreview(nextPreview);
        }
        return;
      }
    }
    const launchSequence = ++gatewayLaunchSequenceRef.current;
    // Panel opens own one capability per instance.
    const requestID = ++gatewayOpenSequenceRef.current;
    const authRevision = getAuthRevision();
    const token = getToken();
    let openBinding = null;
    let viewerURL = app.url;
    let visitor = true;
    let artifact = null;
    let launchFailed = false;
    try {
      const launch = await api.requestArtifactLaunch({ app: app.id, ...(topicId ? { topic_id: topicId } : {}) });
      if (launch?.launch_url) { viewerURL = launch.launch_url; visitor = false; }
      openBinding = normalizeArtifactOpenBinding(launch?.open_binding);
            // The Agent check is skipped while this panel has not loaded its Agent
      // yet (`agentUid` is 0). The binding is signed by the server and names the
      // Agent itself, so an unknown local value is not evidence of a mismatch —
      // rejecting here threw away a perfectly good open on every remount that
      // happened before the Agent list arrived, and the frame came back with no
      // capability at all.
      if (openBinding && (openBinding.topic_id !== String(topicId || '')
        || (Number(agentUid) > 0 && openBinding.agent_uid !== Number(agentUid))
        || openBinding.app_id !== app.id
        || !gatewayAppAllowsBindingOrigin(app, openBinding.app_origin, viewerURL))) {
        void api.revokeArtifactOpenBinding(openBinding.open_ref).catch(() => {});
        openBinding = null;
      }
    } catch {
      // Keep the plain URL; the application will render as a guest.
      launchFailed = true;
    }
    // A refresh must not trade a working session for a guest view. Entering an
    // application accepts the guest fallback so the action never dead-ends, but
    // re-entering one that is already open would revoke its live binding and drop
    // the visitor to a guest over a single flaky launch. Leave it as it was and let
    // the caller report the failure instead.
    if (launchFailed && keepOnLaunchFailure) {
      throw new Error('artifact_refresh_launch_failed');
    }
    if (target === 'panel') {
      // Compatibility with applications also published to the platform registry.
      // Gateway registration alone does not create a versioned task manifest;
      // do not invent a version or imply that a gateway-only app can run tasks.
      try {
        const registry = await api.getCloudArtifacts(agentUid, 'active');
        artifact = (Array.isArray(registry?.artifacts) ? registry.artifacts : [])
          .find((item) => String(item?.id || '') === String(app.id || '')) || null;
      } catch (error) {
        console.warn('[CatsCo] gateway artifact metadata lookup failed', {
          agentUid,
          appId: app.id,
          error: error?.message || String(error),
        });
      }
    }
    if (launchSequence !== gatewayLaunchSequenceRef.current
      || requestID !== gatewayOpenSequenceRef.current || getAuthRevision() !== authRevision || getToken() !== token) {
      if (openBinding) void api.revokeArtifactOpenBinding(openBinding.open_ref).catch(() => {});
      return;
    }
    retireGatewayOpen();
    gatewayOpenRef.current = openBinding;
    const bindingController = new AbortController();
    gatewayBindingControllerRef.current = bindingController;
    onGatewayFrameChange?.(null);
    // Remount the frame only when the address actually changes, or when the
    // address is the plain application page (a reload there costs nothing).
    //
    // A launch address is single-use: the gateway accepts it exactly once. Bumping
    // the key for the same launch address made the browser load it a second time,
    // and the gateway answered with an expired code — the frame then rendered as a
    // guest, which is why the application demanded identity when a task was
    // submitted. Reusing a live frame is both cheaper and the only correct thing.
    const isLaunchAddress = /\/_launch\/|(\?|&)code=/.test(String(viewerURL));
    const sameAddress = String(viewerURL) === gatewayFrameURLRef.current;
    if (!sameAddress || !isLaunchAddress) {
      gatewayReloadKeyRef.current += 1;
      gatewayFrameURLRef.current = String(viewerURL);
    }
    const nextPreview = {
      ...app,
      handoff: app.handoff === liveHandoffRef.current ? app.handoff : undefined,
      viewerURL,
      visitor,
      artifact,
      openBinding,
      bindingSignal: bindingController.signal,
      // The conversation this open belongs to, so a repeat request from the same
      // conversation can be recognised as "already showing" and skipped.
      panelTopicId: String(topicId || ''),
      panelAgentUid: agentUid,
      // The session that minted this open. A later relogin keeps the frame alive
      // but its identity is the previous visitor's, so "already showing" must
      // not cover a different session.
      authRevision: getAuthRevision(),
      authToken: getToken() || '',
    };
    gatewayPreviewRef.current = nextPreview;
    setGatewayPreview(nextPreview);
    // Applications are opened from two places: a card in the conversation, and
    // this panel's own list. Only the first used to reach the conversation's
    // record, so an application opened from the list was remembered nowhere and
    // vanished on the next switch. Reporting it here makes both paths equal.
    onApplicationOpened?.({
      agentUid,
      id: String(app.id || ''),
      url: String(app.url || ''),
      title: String(app.title || ''),
    });
    setGatewayAnnotationMode('off');
    setGatewayAnnotationCapabilityNote('');
  }, [agentUid, onGatewayFrameChange, topicId, retireGatewayOpen]);

  // The refresh action in the toolbar. While an application is open, "refresh"
  // has to mean "show me what the application serves now" — re-reading the
  // catalogue leaves the frame untouched, so a republished application would keep
  // displaying the document it loaded first. Reopening remounts the frame (via its
  // key) and re-mints the launch binding, which is what a fresh entry into the
  // application does too. When no application is open, it refreshes the list.
  const handleRefresh = useCallback(async ({ retry = false } = {}) => {
    if (tab === 'artifact_v2' && v2PreviewRef.current) {
      openArtifactV2(v2PreviewRef.current);
      return;
    }
    const open = gatewayPreview;
    if (tab === 'gateway' && open) {
      // openGatewayApp treats a missing URL as a no-op, which on this path
      // would leave the toolbar button doing nothing at all.
      if (!open.url) {
        setError('应用地址缺失，无法刷新');
        return;
      }
      if (gatewayRefreshing) return;
      const sourceRequest = requestSequenceRef.current;
      setGatewayRefreshing(true);
      if (!retry) setError('');
      try {
        // Only the application is reloaded. Re-reading the catalogue here would use
        // the `tab` captured at click time, so switching tabs mid-refresh would let a
        // stale response overwrite the panel the user is actually looking at.
        await openGatewayApp({ id: open.id, title: open.title, url: open.url }, 'panel', {
          keepOnLaunchFailure: !open.visitor,
          // The user pressed refresh: remounting is the whole point.
          force: true,
        });
        if (retry && requestSequenceRef.current === sourceRequest) setError('');
      } catch {
        if (requestSequenceRef.current === sourceRequest && gatewayPreviewRef.current === open) {
          setError('应用刷新失败，请稍后重试（当前内容保持不变）');
        }
      } finally {
        setGatewayRefreshing(false);
      }
      return;
    }
    await loadContent({ retry });
  }, [gatewayPreview, gatewayRefreshing, loadContent, openArtifactV2, openGatewayApp, tab]);

  // Unmount-only cleanup.
  //
  // This used to depend on the frame-change callback, which the parent rebuilds
  // on every render. React then ran the cleanup on every render, and each run
  // bumped the open sequence — which cancelled the application launch that had
  // just started and left the panel on the catalogue. The latest callback is
  // read through a ref so the effect can run exactly once.
  useEffect(() => () => {
    retireGatewayOpen();
    frameChangeRef.current?.(null);
    modeSyncRef.current = null;
  }, [retireGatewayOpen]);

  useEffect(() => {
    const invalidate = () => {
      liveHandoffRef.current = null;
      retireGatewayOpen();
      onGatewayFrameChange?.(null);
      gatewayPreviewRef.current = null;
      setGatewayPreview(null);
      v2PreviewRef.current = null;
      setV2Preview(null);
      consumedInitialV2Ref.current = null;
      setGatewayAnnotationMode('off');
      // The open that was consumed belongs to the session that just ended. Left
      // in place it would make the next mount believe this conversation is
      // already showing the application, and nothing would be opened for the
      // visitor who is actually here now.
      consumedInitialAppRef.current = null;
    };
    window.addEventListener('cc:auth-changed', invalidate);
    return () => window.removeEventListener('cc:auth-changed', invalidate);
  }, [onGatewayFrameChange, retireGatewayOpen]);

  // The toolbar renders host-acknowledged state only. User intent travels up
  // through onGatewayAnnotationMode; the host (messages view) reports the
  // accepted state back through onGatewayAnnotationState, so neither the
  // cross-origin frame nor a double-click can drive toolbar state directly.
  const handleAnnotationModeSelect = useCallback(async () => {
    if (gatewayAnnotationMode !== 'select' && api.getArtifactAnnotationAccess && gatewayPreview) {
      const request = annotationAccessRequest.current;
      setBlockedAnnotation(null);
      try {
        const access = await api.getArtifactAnnotationAccess(gatewayPreview.id);
        if (annotationAccessRequest.current !== request) return;
        setAnnotationAccess(current => current?.can_manage && access?.can_manage ? current : access);
        if (!access?.allowed) {
          setBlockedAnnotation('批注需要应用授权。');
          return;
        }
      } catch {
        if (annotationAccessRequest.current === request) setBlockedAnnotation('暂时无法确认批注权限，请重试。');
        return;
      }
    }
    if (!topicId && onStartAnnotation && gatewayPreview) {
      if (annotationStartingRef.current) return;
      annotationStartingRef.current = true;
      setAnnotationStarting(true);
      setGatewayAnnotationCapabilityNote('');
      const signal = gatewayPreview.bindingSignal;
      try {
        await onStartAnnotation(gatewayPreview, { signal });
      } catch (error) {
        if (!signal?.aborted) setGatewayAnnotationCapabilityNote(error?.message || '暂时无法创建任务，请重试。');
      } finally {
        annotationStartingRef.current = false;
        setAnnotationStarting(false);
      }
      return;
    }
    if (!artifactOpenBindingUsable(gatewayPreview?.openBinding)) {
      setGatewayAnnotationCapabilityNote('会话绑定不可用，请在原会话重新打开应用后再批注。');
      return;
    }
    const mode = gatewayAnnotationMode === 'select' ? 'off' : 'select';
    onGatewayAnnotationMode?.(mode);
  }, [gatewayPreview, onGatewayAnnotationMode, onStartAnnotation, topicId, gatewayAnnotationMode]);

  useEffect(() => {
    if (typeof onGatewayAnnotationState !== 'function') return undefined;
    onGatewayAnnotationState({
      setMode: (mode) => {
        if (typeof mode === 'string') setGatewayAnnotationMode(mode);
      },
      setCapabilityNote: (note) => setGatewayAnnotationCapabilityNote(String(note || '')),
      reset: () => {
        setGatewayAnnotationMode('off');
        setGatewayAnnotationCapabilityNote('');
      },
    });
    return () => {
      onGatewayAnnotationState(null);
    };
  }, [onGatewayAnnotationState]);

  useEffect(() => () => {
    consumedInitialAppRef.current = null;
  }, []);

  useEffect(() => {
    setArtifacts([]);
    setFiles([]);
    setGatewayApps([]);
    setViewerRelation('');
    setCanPublish(false);
    setTagCounts([]);
    setSelectedTags([]);
    setTagEditorID('');
    setFileCursor({ beforeId: 0, beforeCreatedAt: '' });
    setFileHasMore(false);
    loadContent();
    return () => {
      requestSequenceRef.current += 1;
    };
  }, [loadContent]);

  // An open application belongs to (Agent, conversation), not to the tab that
  // happens to be selected. It is closed only when the panel is pointed at a
  // different conversation — and only then: clearing on the first mount wiped the
  // launch that had just started, which is why returning to a conversation showed
  // the catalogue instead of the application.
  useEffect(() => {
    if (previousTopicIdRef.current === topicId) return undefined;
    previousTopicIdRef.current = topicId;
    retireGatewayOpen();
    onGatewayFrameChange?.(null);
    gatewayPreviewRef.current = null;
    setGatewayPreview(null);
    v2PreviewRef.current = null;
    setV2Preview(null);
    consumedInitialV2Ref.current = null;
    return () => {
      gatewayLaunchSequenceRef.current += 1;
    };
  }, [topicId]);

  useEffect(() => {
    if (!initialApp) {
      consumedInitialAppRef.current = null;
      return;
    }
    if (tab !== 'gateway' || !initialApp.id || !initialApp.url) return;
    const consumed = consumedInitialAppRef.current;
    // Compare by identity of the application, not by object reference. The
    // parent rebuilds `initialApp` on every conversation switch, so a reference
    // check relaunched the iframe and threw away whatever the application was
    // holding — a half-filled form, a scroll position, an open editor. Same
    // application in the same conversation means "already showing it".
    //
    // The exception is the session: an open is signed for the visitor who made
    // it. After a relogin the frame is still there but it is the previous
    // person's session, so this conversation has to open again instead of
    // inheriting drafts that belong to someone else.
    const sameApplication = consumed
      && consumed.agentUid === agentUid
      && consumed.topicId === topicId
      && String(consumed.appId) === String(initialApp.id)
      && String(consumed.appURL) === String(initialApp.url)
      && consumed.requestId === initialApp.handoff?.request_id
      && Number(consumed.authRevision) === Number(getAuthRevision());
    if (sameApplication) return;
    consumedInitialAppRef.current = {
      appId: String(initialApp.id),
      appURL: String(initialApp.url),
      requestId: initialApp.handoff?.request_id,
      agentUid,
      topicId,
      authRevision: getAuthRevision(),
    };
    openGatewayApp(initialApp);
  }, [initialApp, tab, openGatewayApp, agentUid, topicId]);

  useEffect(() => {
    if (!artifactV2Enabled || !initialArtifactV2) {
      consumedInitialV2Ref.current = null;
      return;
    }
    if (tab !== 'artifact_v2' || (!initialArtifactV2.url && !initialArtifactV2.slug)) return;
    const consumed = consumedInitialV2Ref.current;
    const same = consumed
      && consumed.topicId === topicId
      && consumed.openKey === initialArtifactV2.openKey
      && String(consumed.id) === String(initialArtifactV2.id || initialArtifactV2.slug || '')
      && String(consumed.url) === String(initialArtifactV2.url || '');
    if (same) return;
    consumedInitialV2Ref.current = {
      topicId,
      openKey: initialArtifactV2.openKey,
      id: String(initialArtifactV2.id || initialArtifactV2.slug || ''),
      url: String(initialArtifactV2.url || ''),
    };
    openArtifactV2(initialArtifactV2);
  }, [artifactV2Enabled, initialArtifactV2, openArtifactV2, tab, topicId]);

  useEffect(() => {
    setArtifactScope(topicId ? 'current' : 'all');
  }, [agentUid, topicId]);

  useEffect(() => {
    setConfirmError('');
  }, [confirmArtifact, confirmTag]);

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (!isActive || event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      if (overflowRef.current?.open) {
        event.preventDefault();
        closeToolbarMenu(true);
        return;
      }
      if (annotationCapture || gatewayAnnotationMode !== 'off') {
        event.preventDefault();
        onAnnotationCancel?.();
        onGatewayAnnotationMode?.('off');
        return;
      }
      // A nested confirmation owns Escape and must not close its parent panel.
      if (!confirmTag && !confirmArtifact) closePanel();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isActive, closeToolbarMenu, confirmArtifact, confirmTag, closePanel, annotationCapture, gatewayAnnotationMode, onAnnotationCancel, onGatewayAnnotationMode]);

  const copyURL = async (artifact) => {
    try {
      await navigator.clipboard.writeText(artifact.url);
      setCopiedID(artifact.id);
    } catch {
      setError('链接复制失败，请直接打开后从地址栏复制');
    }
  };

  // Copy the gateway's own public address for the application, not the viewer
  // URL. The viewer URL carries this conversation's topic and the application's
  // owner, so a recipient is either refused (they are not in that conversation)
  // or would join a session that is not theirs. The gateway address needs no
  // identity at all, so the recipient sees a public application as a guest.
  //
  // A private application is the exception: the gateway asks for its owner on
  // every request, so the same link only opens for the person who copied it.
  // Saying otherwise would be a promise the copy cannot keep.
  const copyGatewayShareURL = async (app) => {
    const shareURL = gatewayApplicationShareURL(app);
    if (!shareURL) {
      feedback.notify({ tone: 'warning', message: '这个应用暂时没有可分享的地址。' });
      return;
    }
    try {
      await navigator.clipboard.writeText(shareURL);
      setCopiedShareID(app?.id || '');
      feedback.notify({
        tone: 'success',
        message: app?.visibility === 'private'
          ? '分享链接已复制。这是私有应用，只有你自己能打开。'
          : '分享链接已复制，对方无需账号即可打开。',
      });
    } catch {
      feedback.notify({ tone: 'warning', message: '复制失败，请手动复制：' + shareURL });
    }
  };

  const deleteArtifact = async () => {
    if (!confirmArtifact || pendingID) return;
    const artifact = confirmArtifact;
    setPendingID(artifact.id);
    setConfirmError('');
    setError('');
    try {
      await api.deleteCloudArtifact(agentUid, artifact.id);
      setArtifacts((current) => current.filter((item) => item.id !== artifact.id));
      setConfirmArtifact(null);
      notifyArtifactsChanged(agentUid);
      feedback.notify({ tone: 'success', message: '已下架共享成果' });
    } catch (err) {
      setConfirmError(err.message || '下架失败，请稍后重试');
    } finally {
      setPendingID('');
    }
  };

  const publishArtifact = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || pendingID) return;
    const kind = publishArtifactKind(file);
    if (!kind) {
      setError('当前支持发布 HTML 网页或 ZIP 小应用');
      return;
    }
    setPendingID('__publish__');
    setError('');
    try {
      const uploaded = await api.uploadFile(file, 'file');
      const operation = await api.publishCloudArtifact(agentUid, {
        title: publishArtifactTitle(file),
        kind,
        // 服务端按 CATSCO_PUBLIC_BASE_URL 校验发布来源，这里保持应用 origin（不用媒体域）。
        url: new URL(uploaded?.url, window.location.origin).toString(),
        source_topic_id: String(topicId || ''),
      });
      if (operation?.artifact) {
        setArtifacts((current) => [operation.artifact, ...current.filter(
          (artifact) => artifact.id !== operation.artifact.id,
        )]);
      } else {
        await loadContent();
      }
      setArtifactScope('current');
      notifyArtifactsChanged(agentUid);
      feedback.notify({ tone: 'success', message: '已共享内容到云端' });
    } catch (err) {
      setError(err.message || '成果发布失败，请稍后重试');
    } finally {
      setPendingID('');
    }
  };

  const restoreArtifact = async (artifact) => {
    if (pendingID) return;
    setPendingID(artifact.id);
    setError('');
    try {
      await api.restoreCloudArtifact(agentUid, artifact.id);
      setArtifacts((current) => current.filter((item) => item.id !== artifact.id));
      notifyArtifactsChanged(agentUid);
      feedback.notify({ tone: 'success', message: '已恢复共享成果' });
    } catch (err) {
      setError(err.message || '恢复失败，请稍后重试');
    } finally {
      setPendingID('');
    }
  };

  const toggleTagFilter = (tag) => {
    setSelectedTags((current) => current.includes(tag)
      ? current.filter((item) => item !== tag)
      : [...current, tag]);
  };

  const refreshTagCounts = async () => {
    if (!(Number(agentUid || 0) > 0)) return;
    const seq = ++tagCountsRequestSeqRef.current;
    try {
      const result = await api.getCloudArtifactTags(agentUid);
      if (seq !== tagCountsRequestSeqRef.current) return; // 过期响应不覆盖新状态
      const counts = Array.isArray(result?.tags) ? result.tags : [];
      setTagCounts(counts);
      // 已被删除的标签不再作为筛选条件，避免残留筛选把列表清空且无法恢复。
      setSelectedTags((current) => {
        if (current.length === 0) return current;
        const valid = new Set(counts.map((entry) => entry?.tag));
        const next = current.filter((tag) => valid.has(tag));
        return next.length === current.length ? current : next;
      });
    } catch {
      // 标签计数是辅助信息，失败时保持现状即可。
    }
  };

  const deleteTagEverywhere = async () => {
    if (!confirmTag || pendingGlobalTag) return;
    const tag = confirmTag;
    setPendingGlobalTag(tag);
    setConfirmError('');
    setError('');
    try {
      await api.deleteCloudArtifactTagEverywhere(agentUid, tag);
      setConfirmTag(null);
      setArtifacts((current) => current.map((item) => (
        artifactTagList(item).includes(tag)
          ? { ...item, tags: artifactTagList(item).filter((t) => t !== tag) }
          : item
      )));
      await refreshTagCounts();
    } catch (err) {
      setConfirmError(err.message || '标签删除失败，请稍后重试');
    } finally {
      setPendingGlobalTag('');
    }
  };

  const submitTagRename = async () => {
    if (!renamingTag || pendingGlobalTag) return;
    const nextTag = renamingDraft.trim();
    if (!nextTag || nextTag === renamingTag) {
      setRenamingTag(null);
      return;
    }
    setPendingGlobalTag(renamingTag);
    setError('');
    try {
      await api.renameCloudArtifactTag(agentUid, renamingTag, nextTag);
      setArtifacts((current) => current.map((item) => ({
        ...item,
        tags: artifactTagList(item).some((t) => t === renamingTag)
          ? artifactTagList(item)
            .filter((t) => t !== renamingTag && t !== nextTag)
            .concat(nextTag)
          : artifactTagList(item),
      })));
      setRenamingTag(null);
      setRenamingDraft('');
      await refreshTagCounts();
    } catch (err) {
      setError(err.message || '标签重命名失败，请稍后重试');
    } finally {
      setPendingGlobalTag('');
    }
  };

  const saveArtifactTags = async (artifact, nextTags) => {
    if (pendingTagID) return;
    const normalized = [];
    for (const value of nextTags) {
      const tag = String(value || '').trim();
      if (tag && !normalized.includes(tag)) normalized.push(tag);
    }
    setPendingTagID(artifact.id);
    setError('');
    try {
      const result = await api.setCloudArtifactTags(agentUid, artifact.id, normalized);
      const tags = Array.isArray(result?.tags) ? result.tags : normalized;
      setArtifacts((current) => current.map((item) => item.id === artifact.id ? { ...item, tags } : item));
      await refreshTagCounts();
    } catch (err) {
      setError(err.message || '标签保存失败，请稍后重试');
    } finally {
      setPendingTagID('');
    }
  };

  const canFilterArtifactsByTask = useMemo(() => Boolean(topicId) && (artifacts.length === 0 || artifacts.some(
    (artifact) => String(artifact?.source_topic_id || '').trim(),
  )), [artifacts, topicId]);
  const effectiveArtifactScope = topicId && canFilterArtifactsByTask ? artifactScope : 'all';
  const scopedArtifacts = useMemo(() => (
    tab === 'active' && effectiveArtifactScope === 'current'
      ? artifacts.filter((artifact) => {
          const sourceTopicID = String(artifact?.source_topic_id || '').trim();
          return !sourceTopicID || sourceTopicID === String(topicId || '').trim();
        })
      : artifacts
  ), [artifacts, effectiveArtifactScope, tab, topicId]);
  const { visibleArtifacts, artifactGroups } = useMemo(() => {
    const matching = selectedTags.length === 0
      ? scopedArtifacts
      : scopedArtifacts
        .map((artifact) => ({
          artifact,
          matchCount: selectedTags.filter((tag) => artifactTagList(artifact).includes(tag)).length,
        }))
        .filter(({ matchCount }) => matchCount > 0);
    const visible = selectedTags.length === 0
      ? scopedArtifacts
      : matching.map(({ artifact }) => artifact);
    const groups = selectedTags.length > 1
      ? [
          {
            key: 'full-match',
            label: '全部匹配',
            items: matching
              .filter(({ matchCount }) => matchCount === selectedTags.length)
              .map(({ artifact }) => artifact),
          },
          {
            key: 'partial-match',
            label: '部分匹配',
            items: matching
              .filter(({ matchCount }) => matchCount < selectedTags.length)
              .map(({ artifact }) => artifact),
          },
        ].filter((group) => group.items.length > 0)
      : [{ key: 'results', label: '', items: visible }];
    return { visibleArtifacts: visible, artifactGroups: groups };
  }, [scopedArtifacts, selectedTags]);
  const tabMeta = PANEL_TAB_META[tab] || PANEL_TAB_META.active;
  const emptyText = tab === 'active'
    ? selectedTags.length > 0 && scopedArtifacts.length > 0
      ? '没有匹配所选标签的成果'
      : effectiveArtifactScope === 'current'
        ? '当前任务还没有共享成果'
        : tabMeta.emptyText
    : tabMeta.emptyText;
  const visibleCount = {
    files: files.length,
    gateway: gatewayPreview ? 1 : gatewayApps.length,
    artifact_v2: v2Preview ? 1 : v2Apps.length,
  }[tab] ?? visibleArtifacts.length;
  const artifactTabSelected = tab === 'active' || tab === 'deleted';
  const isOwner = viewerRelation === 'owner';
  const uploaderCount = useMemo(() => (
    isOwner && tab === 'active' && !loading && !error
      ? new Set(artifacts
        .filter(item => item.creator_type === 'user' || item.uploader_uid || item.uploader_name)
        .map(item => String(item.uploader_uid || item.creator_uid || item.uploader_name || item.creator_name || ''))
        .filter(Boolean)).size
      : null
  ), [artifacts, error, isOwner, loading, tab]);
  const canManageTags = viewerRelation === 'owner' || viewerRelation === 'friend';
  const hasAgent = Number(agentUid || 0) > 0;
  const gatewayTitle = gatewayPreview?.title || gatewayPreview?.id || '';
  const v2Title = v2Preview?.title || v2Preview?.slug || v2Preview?.id || '';
  const showSectionTabs = !isAppPreviewOpen && !artifactTabSelected
    && ((Boolean(topicId) && hasAgent) || artifactV2Enabled);
  const sectionTabsId = React.useId();
  const headerTitle = isGatewayPreviewOpen
    ? gatewayTitle
    : isArtifactV2PreviewOpen
      ? v2Title
      : tabMeta.title;
  const legacyReturnTab = topicId && legacyReturnTabRef.current === 'files' ? 'files' : 'gateway';
  const backLabel = isGatewayPreviewOpen
    ? '返回应用列表'
    : isArtifactV2PreviewOpen
      ? 'Back to New Artifacts'
      : tab === 'deleted' ? '返回旧版应用'
        : tab === 'active' ? (legacyReturnTab === 'files' ? '返回文件' : '返回应用列表') : '';
  const startAnnotationTask = !topicId && Boolean(onStartAnnotation);
  const annotationLabel = startAnnotationTask ? '新建任务并标注' : '批注应用';
  const annotationToolbarNote = blockedAnnotation || (annotationAccess?.allowed !== false && gatewayAnnotationCapabilityNote);
  const filePageError = tab === 'files' && files.length > 0 && failedFilePageRef.current;
  const retryPending = loading || gatewayRefreshing;
  const recoveryNotice = error && (
    <div
      className={`cloud-artifacts-status error${visibleCount > 0 ? ' is-inline' : ''}${filePageError ? ' is-pagination' : ''}`}
      role="alert"
    >
      <span>{error}</span>
      <button
        type="button"
        className="cc-recovery-button"
        aria-disabled={retryPending}
        aria-busy={retryPending}
        onClick={() => {
          if (retryPending) return;
          if (tab === 'gateway' && gatewayPreview) void beforeLeavingApp(() => handleRefresh({ retry: true }));
          else void loadContent({ ...failedFilePageRef.current, retry: true });
        }}
      >
        {retryPending ? '重试中' : '重试'}
      </button>
    </div>
  );

  const renderArtifact = (artifact) => (
    <article className="cloud-artifact-item" key={artifact.id}>
      {tab === 'active' ? (
        <button
          type="button"
          className="cloud-artifact-main"
          onClick={() => onPreviewArtifact?.(artifact)}
          aria-label={'预览 ' + artifact.title}
        >
          <ArtifactSummary artifact={artifact} />
        </button>
      ) : (
        <div className="cloud-artifact-main is-deleted">
          <ArtifactSummary artifact={artifact} />
        </div>
      )}
      <div className="cloud-artifact-actions">
        {tab === 'active' && (
          <>
            {canManageTags && (
              <button
                type="button"
                onClick={() => setTagEditorID(tagEditorID === artifact.id ? '' : artifact.id)}
                disabled={Boolean(pendingTagID)}
                aria-label={'编辑 ' + artifact.title + ' 的标签'}
                aria-expanded={tagEditorID === artifact.id}
                title="标签"
              >
                <Tag size={17} />
              </button>
            )}
            <button
              type="button"
              onClick={() => copyURL(artifact)}
              disabled={pendingID === artifact.id}
              aria-label={copiedID === artifact.id ? '已复制 ' + artifact.title + ' 链接' : '复制 ' + artifact.title + ' 链接'}
              title={copiedID === artifact.id ? '已复制' : '复制链接'}
            >
              {copiedID === artifact.id
                ? <Check size={20} className="cc-copy-success-icon" aria-hidden="true" />
                : <Copy size={17} />}
            </button>
            {(isOwner || artifact.can_delete) && (
              <button
                type="button"
                className="danger"
                onClick={() => setConfirmArtifact(artifact)}
                disabled={pendingID === artifact.id}
                aria-label={'下架 ' + artifact.title}
                title="下架"
              >
                <Trash2 size={17} />
              </button>
            )}
          </>
        )}
        {tab === 'deleted' && (isOwner || artifact.can_restore) && (
          <button
            type="button"
            onClick={() => restoreArtifact(artifact)}
            disabled={pendingID === artifact.id}
            aria-label={'恢复 ' + artifact.title}
            title="恢复"
          >
            <RotateCcw size={17} className={pendingID === artifact.id ? 'is-spinning' : ''} />
          </button>
        )}
      </div>
      {tab === 'active' && (artifactTagList(artifact).length > 0 || tagEditorID === artifact.id) && (
        <div className="cloud-artifact-tags-row">
          {tagEditorID !== artifact.id && artifactTagList(artifact).map((tag) => (
            <span className="cloud-artifact-tag" key={tag}>
              {tag}
              {canManageTags && (
                <button
                  type="button"
                  onClick={() => saveArtifactTags(artifact, artifactTagList(artifact).filter((item) => item !== tag))}
                  disabled={pendingTagID === artifact.id}
                  aria-label={'移除标签 ' + tag}
                  title="移除标签"
                >
                  <X size={11} />
                </button>
              )}
            </span>
          ))}
          {tagEditorID === artifact.id && (
            <ArtifactTagEditor
              artifact={artifact}
              suggestions={tagCounts}
              pending={pendingTagID === artifact.id}
              onAdd={(tag) => saveArtifactTags(artifact, [...artifactTagList(artifact), tag])}
              onRemove={(tag) => saveArtifactTags(artifact, artifactTagList(artifact).filter((item) => item !== tag))}
              onClose={() => setTagEditorID('')}
            />
          )}
        </div>
      )}
    </article>
  );

  return (
    <>
      <button
        className="v3-file-preview-backdrop"
        type="button"
        aria-label="关闭云文件"
        onClick={closePanel}
      />
      <section className="v3-file-preview-panel cloud-artifacts-panel" aria-label="云文件"
        onClickCapture={isActive ? (event) => trackBetaOpsClick(event, 'artifact') : undefined}>
        <button
          className="v3-file-preview-drag-handle"
          type="button"
          aria-label="关闭云文件"
          onClick={closePanel}
        />
        <header ref={headerRef} className="cloud-artifacts-header">
          {showSectionTabs ? (
            <SlidingSegments className="cloud-artifacts-tabs" value={tab} keyboardTabs role="tablist" aria-label="云内容">
              {Boolean(topicId) && (
                <button type="button" id={`${sectionTabsId}-files`} role="tab" aria-selected={tab === 'files'}
                  aria-controls={`${sectionTabsId}-content`} onClick={() => selectTab('files')}>文件</button>
              )}
              <button type="button" id={`${sectionTabsId}-gateway`} role="tab" aria-selected={tab === 'gateway'}
                aria-controls={`${sectionTabsId}-content`} onClick={() => selectTab('gateway')}>应用</button>
              {artifactV2Enabled && (
                <button type="button" id={`${sectionTabsId}-artifact_v2`} role="tab" aria-selected={tab === 'artifact_v2'}
                  aria-controls={`${sectionTabsId}-content`} onClick={() => selectTab('artifact_v2')}>New Artifacts</button>
              )}
            </SlidingSegments>
          ) : (
            <div className="cloud-artifacts-gateway-heading">
              {backLabel && (
                <button type="button" className="v3-tool" aria-label={backLabel} title={backLabel}
                  onClick={isGatewayPreviewOpen ? () => beforeLeavingApp(() => {
                    returnToGatewayList();
                    focusHeaderNavigation();
                  }) : isArtifactV2PreviewOpen ? () => {
                    returnToArtifactV2List();
                    focusHeaderNavigation();
                  } : () => selectTab(tab === 'deleted' ? 'active' : legacyReturnTab)}>
                  <ArrowLeft size={16} aria-hidden="true" />
                </button>
              )}
              <h2 className="cloud-artifacts-gateway-viewer-title" title={headerTitle}>{headerTitle}</h2>
            </div>
          )}
          <div className="cloud-artifacts-header-actions">
            {tab === 'active' && canPublish && (
              <>
                <button
                  type="button"
                  className="v3-tool"
                  onClick={() => publishInputRef.current?.click()}
                  disabled={Boolean(pendingID)}
                  aria-label="上传成果"
                  title="上传成果"
                >
                  <Upload size={16} aria-hidden="true" className={pendingID === '__publish__' ? 'is-publishing' : ''} />
                </button>
                <input
                  ref={publishInputRef}
                  className="cloud-artifacts-publish-input"
                  type="file"
                  accept=".html,.htm,.zip,text/html,application/zip"
                  onChange={publishArtifact}
                  tabIndex={-1}
                  aria-hidden="true"
                />
              </>
            )}
            {tab === 'active' && isOwner && (
              <button type="button" className="v3-tool" onClick={() => selectTab('deleted')} aria-label="打开回收站" title="回收站">
                <Trash2 size={16} aria-hidden="true" />
              </button>
            )}
            {isGatewayPreviewOpen && (topicId || startAnnotationTask) && (
              <button
                type="button"
                className={`v3-tool cloud-artifacts-annotation-toggle${gatewayAnnotationMode === 'select' ? ' is-active' : ''}`}
                aria-label={annotationLabel}
                aria-pressed={gatewayAnnotationMode === 'select'}
                aria-busy={annotationStarting}
                title={annotationStarting ? '正在创建任务…'
                  : startAnnotationTask || artifactOpenBindingUsable(gatewayPreview.openBinding)
                    ? annotationLabel : '查看批注限制'}
                disabled={annotationStarting}
                onClick={handleAnnotationModeSelect}
              >
                <Pencil size={16} aria-hidden="true" />
                {!startAnnotationTask && <span className="cloud-artifacts-annotation-label">批注</span>}
              </button>
            )}
            {isGatewayPreviewOpen && annotationAccess?.can_manage && (
              <details className="cloud-artifacts-overflow cloud-artifacts-annotation-access" key={gatewayPreview.id}
                onBlur={(event) => {
                  if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'Escape' || !event.currentTarget.open) return;
                  event.preventDefault();
                  event.stopPropagation();
                  event.currentTarget.open = false;
                  event.currentTarget.querySelector('summary')?.focus();
                }}>
                <summary className="v3-tool" aria-label="批注权限" title="批注权限"><Users size={16} aria-hidden="true" /></summary>
                <div className="cloud-artifacts-overflow-popover cloud-artifacts-annotation-access-popover">
                  <strong>允许通过批注修改</strong>
                  {annotationAccess.mode && <>
                    <div className="cloud-artifacts-annotation-mode" role="group" aria-label="批注方式">
                      {[['approval', '需要审批'], ['open', '无需审批']].map(([mode, label]) => (
                        <button type="button" className="oc-btn oc-btn-default" key={mode}
                          disabled={annotationAccessSaving} aria-pressed={annotationAccess.mode === mode}
                          onClick={() => { if (annotationAccess.mode !== mode) void changeAnnotationAccess(mode); }}>{label}</button>
                      ))}
                    </div>
                    {annotationAccess.mode === 'open' && <p>登录并打开这个应用的人都可以批注并请助手修改。</p>}
                    <a className="cloud-artifacts-annotation-review-link" href={artifactReviewURL(gatewayPreview.id)}
                      target="_blank" rel="noopener noreferrer">打开批注页面</a>
                  </>}
                  {annotationAccess.mode !== 'open' && (annotationAccess.friends?.length ? annotationAccess.friends.map(friend => (
                    <label key={friend.uid}>
                      <span>{friend.name || friend.uid}</span>
                      <input type="checkbox" checked={friend.granted} disabled={annotationAccessSaving}
                        onChange={() => changeAnnotationAccess(friend)} />
                    </label>
                  )) : <p>这个 Agent 还没有可授权的好友。</p>)}
                  {annotationAccessError && <p role="alert">{annotationAccessError}</p>}
                </div>
              </details>
            )}
            {isGatewayPreviewOpen && (
              <button type="button" className="v3-tool cloud-artifacts-desktop-action" onClick={() => beforeLeavingApp(handleRefresh)}
                disabled={gatewayRefreshing} aria-busy={gatewayRefreshing} aria-label="刷新应用" title="刷新应用">
                <RefreshCw size={16} aria-hidden="true" className={gatewayRefreshing ? 'is-spinning' : ''} />
              </button>
            )}
            {workspacePreviewActive && onToggleWorkspaceFullscreen && (
              <button className="v3-tool cc-workspace-fullscreen-action" type="button"
                aria-label={workspaceFullscreen ? `还原${workspaceFullscreenLabel}视图` : `全屏查看${workspaceFullscreenLabel}`}
                title={workspaceFullscreen ? `还原${workspaceFullscreenLabel}视图（Esc）` : `全屏查看${workspaceFullscreenLabel}`}
                aria-pressed={workspaceFullscreen} onClick={onToggleWorkspaceFullscreen}>
                {workspaceFullscreen ? <Minimize2 size={16} aria-hidden="true" /> : <Maximize2 size={16} aria-hidden="true" />}
              </button>
            )}
            {isGatewayPreviewOpen && (
              <button type="button" className="v3-tool cloud-artifacts-desktop-action"
                aria-label={`在新页面打开 ${gatewayTitle}`} title="新页面打开" onClick={() => openGatewayApp(gatewayPreview, 'window')}>
                <ExternalLink size={16} aria-hidden="true" />
              </button>
            )}
            {isArtifactV2PreviewOpen && (
              <ArtifactV2PreviewActions
                preview={v2Preview}
                title={v2Title}
                topicId={topicId}
                isActive={isActive}
                onRefresh={() => handleRefresh()}
                onOpenNewTab={openArtifactV2InNewTab}
              />
            )}
            {!isAppPreviewOpen && (
              <button type="button" className="v3-tool" onClick={handleRefresh} disabled={loading} aria-label="刷新当前栏目" title="刷新当前栏目">
                <RefreshCw size={16} aria-hidden="true" className={loading ? 'is-spinning' : ''} />
              </button>
            )}
            {(isGatewayPreviewOpen || (hasAgent && !artifactTabSelected && tab !== 'artifact_v2')) && (
              <details ref={overflowRef} className={`cloud-artifacts-overflow${isGatewayPreviewOpen ? ' cloud-artifacts-mobile-action' : ''}`} onBlur={(event) => {
                if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) closeToolbarMenu();
              }}>
                <summary className="v3-tool" aria-label="更多操作" title="更多操作">
                  {isGatewayPreviewOpen && gatewayRefreshing
                    ? <RefreshCw size={16} className="is-spinning" aria-hidden="true" />
                    : <MoreHorizontal size={16} aria-hidden="true" />}
                </summary>
                <div className="cloud-artifacts-overflow-popover" role="group" aria-label="更多操作">
                  {isGatewayPreviewOpen ? (
                    <>
                      <button type="button" disabled={gatewayRefreshing} onClick={() => {
                        closeToolbarMenu(true);
                        void beforeLeavingApp(handleRefresh);
                      }}><RefreshCw size={16} aria-hidden="true" />刷新应用</button>
                      <button type="button" aria-label={`在新页面打开 ${gatewayTitle}`} onClick={() => {
                        closeToolbarMenu(true);
                        openGatewayApp(gatewayPreview, 'window');
                      }}><ExternalLink size={16} aria-hidden="true" />新页面打开</button>
                    </>
                  ) : (
                    <button type="button" onClick={() => {
                      closeToolbarMenu();
                      legacyReturnTabRef.current = tab;
                      selectTab('active');
                    }}><History size={16} aria-hidden="true" />旧版应用</button>
                  )}
                </div>
              </details>
            )}
            <button type="button" className="v3-tool" onClick={closePanel} aria-label="关闭侧栏" title="关闭侧栏">
              <X size={16} aria-hidden="true" />
            </button>
          </div>
          {isGatewayPreviewOpen && annotationToolbarNote && (
            <div className="cloud-artifacts-annotation-note">
              <span role="status">{annotationToolbarNote}</span>
              {blockedAnnotation && annotationAccess?.allowed === false && <a href={artifactReviewURL(gatewayPreview.id)}
                target="_blank" rel="noopener noreferrer">申请批注</a>}
              {(blockedAnnotation || gatewayAnnotationCapabilityNote) && (
                <button type="button" aria-label="关闭批注提示" onClick={() => {
                  setBlockedAnnotation(null);
                  setGatewayAnnotationCapabilityNote('');
                }}>
                  <X size={14} aria-hidden="true" />
                </button>
              )}
            </div>
          )}
        </header>

        <div data-loading-region="" className={`cloud-artifacts-body${isAppPreviewOpen ? ' is-app-preview' : ''}${loading && !error && visibleCount === 0 ? ' is-loading' : ''}`}
          id={showSectionTabs ? `${sectionTabsId}-content` : undefined}
          role={showSectionTabs ? 'tabpanel' : undefined}
          aria-labelledby={showSectionTabs ? `${sectionTabsId}-${tab}` : undefined}>
          {artifactTabSelected && tab !== 'deleted' && (
            <div className="cloud-artifacts-context-note">
              <div className="cloud-artifacts-context-copy">
                <strong>共享成果</strong>
                {uploaderCount !== null && <span>共 {artifacts.length} 项成果 · {uploaderCount} 位上传者</span>}
              </div>
              <ArtifactFilters
                value={effectiveArtifactScope}
                canSelectCurrent={canFilterArtifactsByTask}
                onScopeChange={setArtifactScope}
                tags={tagCounts}
                selectedTags={selectedTags}
                onToggleTag={toggleTagFilter}
                onReset={() => {
                  setArtifactScope('all');
                  setSelectedTags([]);
                }}
                canManageTags={canManageTags}
                renamingTag={renamingTag}
                renamingDraft={renamingDraft}
                onRenamingDraftChange={setRenamingDraft}
                onStartRename={(tag) => {
                  setRenamingTag(tag);
                  setRenamingDraft(tag);
                }}
                onCancelRename={() => setRenamingTag(null)}
                onSubmitRename={submitTagRename}
                onDeleteTag={setConfirmTag}
                pendingTag={pendingGlobalTag}
              />
              {tab === 'active' && selectedTags.length > 0 && (
                <div className="cloud-artifacts-active-filters" role="group" aria-label="已选标签">
                  {selectedTags.map((tag) => (
                    <button
                      type="button"
                      className="cloud-artifact-active-filter-chip"
                      key={tag}
                      aria-label={'移除筛选标签 ' + tag}
                      onClick={() => toggleTagFilter(tag)}
                    >
                      <span>{tag}</span>
                      <X size={12} aria-hidden="true" />
                    </button>
                  ))}
                  <button
                    type="button"
                    className="cloud-artifact-active-filter-clear"
                    onClick={() => setSelectedTags([])}
                  >
                    清除标签
                  </button>
                </div>
              )}
            </div>
          )}
          {loading && !error && visibleCount === 0 && (
            <LoadingState
              kind={tab === 'files' ? 'document' : 'apps'}
              label={tabMeta.loadingLabel}
            />
          )}
          {!filePageError && recoveryNotice}
          {!loading && !error && visibleCount === 0 && (
            <div className="cloud-artifacts-status">
              <span>{emptyText}</span>
              {tab === 'active' && (selectedTags.length > 0 || effectiveArtifactScope === 'current') && (
                <button type="button" onClick={() => { setSelectedTags([]); setArtifactScope('all'); }}>清除筛选</button>
              )}
            </div>
          )}
          {tab === 'files' && files.length > 0 && (
            <>
              <div className="cloud-artifacts-list">
                {files.map((file) => (
                  <HistoricalFileItem
                    file={file}
                    key={file.id}
                    onPreviewFile={onPreviewFile}
                  />
                ))}
              </div>
              {filePageError ? recoveryNotice : fileHasMore && (
                <button
                  type="button"
                  className="cloud-artifacts-load-more"
                  disabled={loading}
                  onClick={() => loadContent({ append: true, ...fileCursor })}
                >
                  {loading ? '正在加载...' : '加载更多'}
                </button>
              )}
            </>
          )}
          {artifactV2Enabled && tab === 'artifact_v2' && (
            <ArtifactV2TabBody
              preview={v2Preview}
              title={v2Title}
              apps={v2Apps}
              onOpenApp={openArtifactV2}
              frameRef={setV2FrameEl}
              capsule={(
                <ArtifactV2UiBridgeCapsule
                  visible={v2CapsuleVisible && isActive}
                  botDisplayName={botDisplayName}
                  motionMode={v2BridgeMotionMode}
                  onToggleMotionMode={handleToggleV2MotionMode}
                  onTakeover={handleTakeoverV2UiBridge}
                />
              )}
            />
          )}
          {tab === 'gateway' && gatewayPreview && (
            <div
              className="cloud-artifacts-gateway-viewer"
              style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}
            >
              {handoffState && <p className="cloud-artifacts-gateway-viewer-note" role="status">{HANDOFF_LABELS[handoffState]}</p>}
              {gatewayPreview.visitor && (
                <p className="cloud-artifacts-gateway-viewer-note" role="status">
                  身份未附带，按访客打开
                </p>
              )}
              {annotationCapture && (
                <GatewayAnnotationPopover
                  key={annotationCapture.captureKey}
                  capture={annotationCapture}
                  draftLabel={annotationCapture.savedEvidence ? '保存修改' : '添加批注'}
                  savedEvidence={annotationCapture.savedEvidence}
                  onSubmit={onAnnotationSubmit}
                  onScreenshot={onAnnotationScreenshot}
                  onCancel={onAnnotationCancel}
                />
              )}
              <iframe
                ref={gatewayFrameElementRef}
                className="cloud-artifacts-gateway-frame"
                key={gatewayReloadKeyRef.current}
                // The launch address stays in `src` for the life of this frame.
                //
                // The launch code is what carries the visitor's identity. Loading
                // the plain application address makes the frame a guest, and an
                // application that needs to know who is asking refuses to run —
                // that is exactly the "需要先确认身份 / 没有携带登录凭据" page.
                //
                // An earlier attempt navigated to the stable address after load,
                // on the theory that the gateway had already set a session cookie.
                // It had not: the navigation reloaded the app without its code, so
                // every open landed on the identity page and the frame visibly
                // white-flashed. Do not do that again. The frame is built once per
                // open (`key`) and never remounted, which is what keeps a single
                // single-use code valid for the whole session.
                src={gatewayPreview.viewerURL || gatewayPreview.url}
                title={gatewayPreview.title || gatewayPreview.id}
                onLoad={event => handoffFrameLoaded(event.currentTarget)}
                sandbox="allow-scripts allow-forms allow-same-origin allow-popups allow-modals allow-downloads"
                referrerPolicy="no-referrer"
                style={{ flex: 1, width: '100%', border: 0, background: '#fff' }}
              />
            </div>
          )}
          {tab === 'gateway' && gatewayApps.length > 0
            && (!gatewayPreview || typeof onGatewayFrameChange === 'function') && (
            // The catalogue stays mounted behind the viewer, but only in the
            // panel that is actually on screen.
            //
            // Returning from an application used to tear the list down and build
            // it again; while an application was open the list simply was not in
            // the document at all. Anything that reaches for the list — the
            // annotation recovery path, a restored draft, a test — then found
            // nothing. Keeping it rendered costs one tree and makes "返回" instant.
            //
            // A panel parked in another conversation deliberately does not render
            // it: two catalogues in one document would put a second, off-screen
            // application button behind the visible one.
            <div
              className="cloud-artifacts-list"
              style={gatewayPreview ? { display: 'none' } : undefined}
            >
              {gatewayApps.map((app) => {
                const updatedAt = formatUpdatedAt(app?.updated_at || '');
                // The catalogue is the caller's, so which Agent published an
                // application and who asked for it is not implied by the
                // conversation. Say both, and name them to a screen reader too.
                const publishedBy = String(app?.agent_name || '').trim();
                const createdBy = String(app?.creator_name || '').trim();
                const openLabel = [
                  `打开应用 ${app?.title || app?.id || ''}`,
                  publishedBy ? `由 ${publishedBy} 发布` : '',
                  createdBy ? `创建人 ${createdBy}` : '',
                ].filter(Boolean).join('，');
                return (
                  <article className="cloud-artifact-item" key={app?.id || app?.url}>
                    <button
                      type="button"
                      className="cloud-artifact-main"
                      onClick={() => openGatewayApp(app, 'panel')}
                      aria-label={openLabel}
                    >
                      <span className="cloud-artifact-kind-icon application" aria-hidden="true">
                        <Cloud size={22} />
                      </span>
                      <div className="cloud-artifact-copy">
                        <h4>{app?.title || app?.id}</h4>
                        <p>
                          {publishedBy && <span>{publishedBy} 发布</span>}
                          {createdBy && <span>创建人 {createdBy}</span>}
                          {app?.status && <span>{app.status}</span>}
                          {updatedAt && <span>{updatedAt}</span>}
                        </p>
                      </div>
                    </button>
                    <div className="cloud-artifact-actions">
                      <button
                        type="button"
                        aria-label={'在新页面打开 ' + (app?.title || app?.id || '')}
                        title="在新页面打开"
                        onClick={() => openGatewayApp(app, 'window')}
                      >
                        <ExternalLink size={17} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        aria-label={copiedShareID === app?.id
                          ? '已复制 ' + (app?.title || app?.id || '') + ' 的分享链接'
                          : '复制 ' + (app?.title || app?.id || '') + ' 的分享链接'}
                        title={copiedShareID === app?.id
                          ? (app?.visibility === 'private' ? '已复制（只有你自己能打开）' : '已复制（对方无需账号即可打开）')
                          : (app?.visibility === 'private' ? '复制分享链接（私有应用，只有你自己能打开）' : '复制分享链接（对方无需账号即可打开）')}
                        onClick={() => copyGatewayShareURL(app)}
                      >
                        {copiedShareID === app?.id
                          ? <Check size={17} aria-hidden="true" />
                          : <Share2 size={17} aria-hidden="true" />}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
          {artifactTabSelected && visibleArtifacts.length > 0 && (
            <div className="cloud-artifact-result-groups">
              {artifactGroups.map((group, index) => (
                <section className="cloud-artifact-result-group" key={group.key}>
                  {group.label && (
                    <h3 className="cloud-artifact-result-group-title">
                      <span>{group.label}</span>
                      <span className="cloud-artifact-result-group-count">{group.items.length}</span>
                    </h3>
                  )}
                  <div className="cloud-artifacts-list">
                    {group.items.map(renderArtifact)}
                  </div>
                  {group.label && index < artifactGroups.length - 1 && <div className="cloud-artifact-result-group-divider" aria-hidden="true" />}
                </section>
              ))}
            </div>
          )}
        </div>

        {confirmArtifact && (
          <ArtifactConfirm
            label="确认下架成果"
            title={`下架“${confirmArtifact.title}”？`}
            message="下架后其他成员将无法打开，Agent 所有者可以从回收站恢复。"
            actionLabel={pendingID ? '正在下架...' : '下架'}
            pending={Boolean(pendingID)}
            error={confirmError}
            onClose={() => !pendingID && setConfirmArtifact(null)}
            onConfirm={deleteArtifact}
          />
        )}
        {confirmTag && (
          <ArtifactConfirm
            label="确认删除标签"
            title={`删除标签「${confirmTag}」？`}
            message="该标签将从本 Agent 的所有成果中移除。"
            actionLabel={pendingGlobalTag ? '正在删除...' : '删除'}
            pending={Boolean(pendingGlobalTag)}
            error={confirmError}
            onClose={() => !pendingGlobalTag && setConfirmTag(null)}
            onConfirm={deleteTagEverywhere}
          />
        )}
        {detachDialog}
      </section>
    </>
  );
}

export function GatewayAnnotationPopover({ capture, onSubmit, onScreenshot, onCancel, destinationLabel = '原会话', review = false, draftLabel, savedEvidence, onBodyChange }) {
  const [body, setBody] = useState(capture.body || '');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [screenshot, setScreenshot] = useState(savedEvidence?.capture || null);
  const [screenshotState, setScreenshotState] = useState(() => savedEvidence
    ? savedEvidence.capture ? 'ready' : 'skipped' : 'capturing');
  const [screenshotError, setScreenshotError] = useState('');
  const [showScreenshots, setShowScreenshots] = useState(Boolean(savedEvidence?.capture));
  const [includeViewport, setIncludeViewport] = useState(() =>
    Boolean(review && savedEvidence?.capture?.screenshots.some(image => image.role === 'full')));
  const [textOnly, setTextOnly] = useState(Boolean(savedEvidence && !savedEvidence.capture));
  const screenshotGenerationRef = useRef(0);
  const screenshotControllerRef = useRef(null);
  const [queuedAdd, setQueuedAdd] = useState(null);
  const captureScreenshot = useCallback(async () => {
    const generation = ++screenshotGenerationRef.current;
    setQueuedAdd(null);
    screenshotControllerRef.current?.abort();
    const controller = new AbortController();
    screenshotControllerRef.current = controller;
    if (capture.invalidated) {
      setScreenshot(null); setScreenshotState('stale'); setTextOnly(false);
      setScreenshotError('应用位置已变化，评论已保留。请在应用中重新选择目标。');
      return;
    }
    setScreenshotState('capturing'); setScreenshotError(''); setScreenshot(null); setTextOnly(false);
    try {
      if (typeof onScreenshot !== 'function') throw new Error('截图组件未就绪，请重试');
      const result = await onScreenshot(capture, controller.signal);
      if (!activeRef.current || generation !== screenshotGenerationRef.current) return;
      const blank = await isBlankEmbeddedCrop(result);
      if (!activeRef.current || generation !== screenshotGenerationRef.current) return;
      if (blank) {
        setScreenshotState('failed');
        setScreenshotError('选区截图看起来是空白的。请重新截图，或只保留评论和定位。');
        return;
      }
      const maskedOnly = result.warnings?.length > 0
        && result.warnings.every(code => code === 'sensitive-content-masked');
      setScreenshot({ ...result, maskedOnly, warnings: screenshotWarnings(result.warnings) });
      setScreenshotState('ready');
    } catch (failure) {
      if (!activeRef.current || generation !== screenshotGenerationRef.current) return;
      setScreenshotState('failed');
      setScreenshotError(review ? '暂时无法截图，请重试或仅发送评论和定位。' : failure?.message || '截图失败，请重试');
    }
  }, [capture, onScreenshot, review]);
  const popupRef = useRef(null);
  const outlineRef = useRef(null);
  const inputRef = useRef(null);
  const activeRef = useRef(true);
  const sendingRef = useRef(false);
  useEffect(() => {
    activeRef.current = true;
    inputRef.current?.focus({ preventScroll: true });
    return () => { activeRef.current = false; screenshotControllerRef.current?.abort(); };
  }, []);
  useEffect(() => {
    if (savedEvidence) return undefined;
    // StrictMode rehearses effects before committing. Do not start a renderer
    // job for that discarded effect: it cannot be synchronously aborted.
    let disposed = false;
    queueMicrotask(() => { if (!disposed) void captureScreenshot(); });
    return () => {
      disposed = true;
      screenshotGenerationRef.current += 1;
      screenshotControllerRef.current?.abort();
    };
  }, [captureScreenshot, savedEvidence]);
  useLayoutEffect(() => {
    const popup = popupRef.current;
    const frame = capture.frame;
    const measure = () => {
      if (!frame?.isConnected) { onCancel?.(); return; }
      const bounds = frame.getBoundingClientRect();
      const width = bounds.width - 2 * frame.clientLeft;
      const height = bounds.height - 2 * frame.clientTop;
      const viewport = {
        left: bounds.left + frame.clientLeft, top: bounds.top + frame.clientTop,
        right: bounds.left + frame.clientLeft + width,
        bottom: bounds.top + frame.clientTop + height,
      };
      const rect = capture.target?.rect;
      const outline = outlineRef.current;
      if (outline && rect) {
        Object.assign(outline.style, {
          left: (viewport.left + rect.x * width) + 'px',
          top: (viewport.top + rect.y * height) + 'px',
          width: (rect.width * width) + 'px',
          height: (rect.height * height) + 'px',
        });
      }
      if (popup) positionAnnotationComposer(popup, viewport, outline?.getBoundingClientRect(), { fixed: true });
    };
    measure();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    if (frame) observer?.observe(frame);
    if (popup) observer?.observe(popup);
    window.addEventListener('resize', measure);
    window.visualViewport?.addEventListener('resize', measure);
    window.visualViewport?.addEventListener('scroll', measure);
    const scrolled = event => {
      if (!(event.target instanceof Node) || !popup?.contains(event.target)) measure();
    };
    window.addEventListener('scroll', scrolled, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
      window.visualViewport?.removeEventListener('resize', measure);
      window.visualViewport?.removeEventListener('scroll', measure);
      window.removeEventListener('scroll', scrolled, true);
    };
  }, [capture, onCancel]);
  // Only local drafts can be added early. Sending to the conversation always
  // needs an explicit action after the user has the finished drafts.
  const canQueue = Boolean(draftLabel && !savedEvidence && screenshotState === 'capturing');
  useLayoutEffect(() => {
    // A new pointer selection in the embedded app invalidates the previous
    // screenshot before the host can receive it. Protect a confirmed add only.
    const frame = capture.frame;
    if (!frame || queuedAdd === null || capture.invalidated) return undefined;
    const previous = frame.style.pointerEvents;
    frame.style.pointerEvents = 'none';
    return () => { frame.style.pointerEvents = previous; };
  }, [capture, queuedAdd]);
  const submit = useCallback(async () => {
    const comment = body.trim();
    if (capture.invalidated || !comment || Array.from(comment).length > 2000 || sendingRef.current) return;
    if (canQueue) {
      setQueuedAdd(screenshotGenerationRef.current);
      return;
    }
    if (!textOnly && screenshotState !== 'ready') return;
    sendingRef.current = true;
    setPending(true); setError('');
    try {
      const evidence = !textOnly && screenshot && review ? {
        ...screenshot,
        screenshots: screenshot.screenshots.filter(image => image.role === 'crop' || includeViewport),
      } : screenshot;
      await onSubmit?.(capture, comment, textOnly ? null : evidence);
    } catch (failure) {
      if (activeRef.current) setError(failure?.message || '发送失败，请重试');
    } finally {
      sendingRef.current = false;
      if (activeRef.current) setPending(false);
    }
  }, [body, canQueue, capture, includeViewport, onSubmit, review, screenshot, screenshotState, textOnly]);
  useEffect(() => {
    if (queuedAdd === null || screenshotState === 'capturing') return;
    setQueuedAdd(null);
    if (queuedAdd !== screenshotGenerationRef.current || capture.invalidated || screenshotState !== 'ready') return;
    if (screenshot.warnings.length && !screenshot.maskedOnly) {
      setShowScreenshots(true);
      return;
    }
    void submit();
  }, [capture, queuedAdd, screenshot, screenshotState, submit]);
  const elementLabel = /^[\w-]+ (?:"(.*)"|\[(.*)\])$/.exec(capture?.label || '');
  const targetSummary = capture?.target?.text || elementLabel?.[1] || elementLabel?.[2]
    || (capture?.kind === 'element' ? '所选元素' : '所选区域');
  const commentLength = Array.from(body.trim()).length;
  const destination = review ? destinationLabel : `发送至${destinationLabel}`;
  const attachmentLabel = textOnly ? '仅文字与定位'
    : screenshotState === 'capturing' ? (queuedAdd !== null ? '截图完成后可继续框选' : '正在生成截图…')
      : screenshot?.maskedOnly ? '已遮挡输入内容 · 查看'
        : screenshot?.warnings?.length ? '截图可能不完整' : review ? (includeViewport ? '视口和选区 · 查看' : '选区截图 · 查看') : '查看截图';
  const outline = !savedEvidence && !capture?.invalidated && capture?.target?.rect && <div ref={outlineRef}
    className="gateway-annotation-target-outline file-annotation-region-outline" aria-hidden="true" />;
  const change = event => {
    const value = event.currentTarget.value;
    if (capture) capture.body = value;
    setQueuedAdd(null);
    setBody(value);
    onBodyChange?.(value);
  };
  const sendDisabled = capture.invalidated || pending || queuedAdd !== null || !commentLength || commentLength > 2000
    || (!canQueue && !textOnly && screenshotState !== 'ready');
  const evidenceAvailable = capture && !capture.invalidated && screenshotState !== 'failed';
  const evidenceToggle = evidenceAvailable && <button type="button"
    className="gateway-annotation-evidence-toggle" aria-expanded={showScreenshots} aria-live="polite"
    onClick={() => setShowScreenshots(visible => !visible)}>{attachmentLabel}</button>;
  const evidence = capture && <>
    {screenshotState === 'stale' && <p className="file-annotation-popover-error" role="alert">{screenshotError}</p>}
    {screenshotState === 'failed' && <div role="alert" className="file-annotation-popover-error">
      <p>{screenshotError}</p>
      <div className="file-annotation-recovery">
        <button type="button" className="file-annotation-retry" onClick={() => void captureScreenshot()} disabled={pending}>重新捕获截图</button>
      </div>
    </div>}
    <div className="gateway-annotation-screenshots" aria-label="批注截图"
      hidden={capture.invalidated || (!showScreenshots && screenshotState !== 'failed')}>
      {screenshotState === 'ready' && screenshot?.screenshots.map(image => (
        <figure key={image.role}>
          <img src={image.data_url} alt={image.role === 'full' ? '应用视口截图' : '选区截图'} decoding="async" loading="lazy" />
          <figcaption>{image.role === 'full' ? '应用视口' : '选区及周边'}</figcaption>
        </figure>
      ))}
      {review && !textOnly && screenshot?.screenshots.some(image => image.role === 'full') &&
        <label><input type="checkbox" checked={includeViewport} disabled={pending}
          onChange={event => setIncludeViewport(event.currentTarget.checked)} />额外附上整个应用视口</label>}
      {(!savedEvidence || savedEvidence.capture) && !capture.invalidated && <label><input type="checkbox" checked={textOnly} disabled={pending}
        onChange={event => {
          if (savedEvidence) {
            setTextOnly(event.currentTarget.checked);
          } else if (event.currentTarget.checked) {
            setQueuedAdd(null);
            setIncludeViewport(false);
            screenshotGenerationRef.current += 1;
            screenshotControllerRef.current?.abort();
            setTextOnly(true); setScreenshot(null); setScreenshotState('skipped');
          } else void captureScreenshot();
        }} />仅发送评论和定位，不含截图</label>}
      {screenshot?.warnings?.length > 0 && <p role="status">{screenshot.warnings.join('；')}</p>}
      {!review && !draftLabel && <p>{destination}</p>}
    </div>
    {review && <small>{destination}</small>}
    {commentLength >= 1800 && <p className={`file-annotation-countdown${commentLength > 2000 ? ' is-error' : ''}`}>
      {commentLength} / 2000
    </p>}
    {error && <p className="file-annotation-popover-error" role="alert">{error}</p>}
  </>;
  return createPortal(<>
    {outline}
    <section ref={popupRef} className="gateway-annotation-popover file-annotation-popover"
      data-anchored role="dialog" aria-label="应用批注"
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.isComposing || event.keyCode === 229) {
          event.stopPropagation();
          return;
        }
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onCancel?.(); }
        else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault(); void submit();
        }
      }}>
      <div className="file-annotation-composer-heading">
        <strong className="file-annotation-popover-target" title={targetSummary}>{targetSummary}</strong>
      </div>
      <textarea ref={inputRef} aria-label="批注内容" placeholder="描述这里需要怎样修改…" value={body}
        disabled={pending} onChange={change} />
      {evidence}
      <div className="file-annotation-composer-tools">
        {evidenceToggle}
        <div className="gateway-annotation-popover-actions file-annotation-popover-actions">
          <button type="button" className="file-annotation-cancel" aria-label="取消批注" onClick={onCancel}>取消</button>
          <button type="button" title={draftLabel ? undefined : destination} disabled={sendDisabled}
            onClick={() => void submit()}>{queuedAdd !== null ? '添加中…' : draftLabel || (pending ? '发送中…' : '发送')}</button>
        </div>
      </div>
    </section>
  </>, document.body);
}

function ArtifactConfirm({ label, title, message, actionLabel, pending, error, onClose, onConfirm }) {
  const dialogRef = useRef(null);
  const cancelRef = useRef(null);
  const descriptionID = React.useId();
  useDialogBehavior(dialogRef, { onClose, initialFocusRef: cancelRef });
  return (
    <div className="cloud-artifact-confirm-backdrop" onClick={onClose}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="cloud-artifact-confirm"
        role="alertdialog"
        aria-modal="true"
        aria-label={label}
        aria-describedby={descriptionID}
        aria-busy={pending}
        onClick={(event) => event.stopPropagation()}
      >
        <h4>{title}</h4>
        <p id={descriptionID}>{message}</p>
        {error && <p className="cloud-artifact-confirm-error" role="alert">{error}</p>}
        <div className="cloud-artifact-confirm-actions">
          <button ref={cancelRef} type="button" onClick={onClose} disabled={pending}>取消</button>
          <button type="button" className="danger" onClick={onConfirm} disabled={pending}>{actionLabel}</button>
        </div>
      </div>
    </div>
  );
}

function ArtifactFilters({
  value,
  canSelectCurrent,
  onScopeChange,
  tags,
  selectedTags,
  onToggleTag,
  onReset,
  canManageTags,
  renamingTag,
  renamingDraft,
  onRenamingDraftChange,
  onStartRename,
  onCancelRename,
  onSubmitRename,
  onDeleteTag,
  pendingTag,
}) {
  const [open, setOpen] = useState(false);
  const [managing, setManaging] = useState(false);
  const [query, setQuery] = useState('');
  const [floatingStyle, setFloatingStyle] = useState(null);
  const [placement, setPlacement] = useState('bottom');
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const panelRef = useRef(null);
  const panelID = React.useId();
  const cancelRenameRef = useRef(onCancelRename);
  cancelRenameRef.current = onCancelRename;
  const activeFilterCount = selectedTags.length + (value === 'current' ? 1 : 0);
  const scopeLabel = value === 'current' ? '当前任务' : '全部成果';
  const hasFilters = activeFilterCount > 0;
  const unavailable = !canSelectCurrent && tags.length === 0 && !hasFilters;
  const showSearch = tags.length > 8 || query.length > 0;
  const filteredTags = tags.filter(({ tag }) => tag.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));

  const close = useCallback(({ restoreFocus = false } = {}) => {
    setOpen(false);
    setManaging(false);
    setQuery('');
    cancelRenameRef.current();
    setFloatingStyle(null);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    const panel = panelRef.current;
    if (!open || !trigger || !panel) return;

    const triggerRect = trigger.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const width = Math.min(FILTER_POPOVER_WIDTH, viewportWidth - (FILTER_POPOVER_GUTTER * 2));
    const availableBelow = viewportHeight - triggerRect.bottom - FILTER_POPOVER_GUTTER - FILTER_POPOVER_GAP;
    const availableAbove = triggerRect.top - FILTER_POPOVER_GUTTER - FILTER_POPOVER_GAP;
    const measuredHeight = panel.scrollHeight + (panel.offsetHeight - panel.clientHeight);
    const opensAbove = availableBelow < Math.min(measuredHeight, 260) && availableAbove > availableBelow;
    const availableHeight = Math.max(96, Math.floor(opensAbove ? availableAbove : availableBelow));
    const maxHeight = Math.min(
      FILTER_POPOVER_MAX_HEIGHT,
      viewportHeight - (FILTER_POPOVER_GUTTER * 2),
      availableHeight,
    );
    const renderedHeight = Math.min(measuredHeight, maxHeight);
    const left = Math.min(
      Math.max(triggerRect.right - width, FILTER_POPOVER_GUTTER),
      viewportWidth - FILTER_POPOVER_GUTTER - width,
    );
    const top = opensAbove
      ? Math.max(FILTER_POPOVER_GUTTER, triggerRect.top - FILTER_POPOVER_GAP - renderedHeight)
      : Math.min(
        viewportHeight - FILTER_POPOVER_GUTTER - renderedHeight,
        triggerRect.bottom + FILTER_POPOVER_GAP,
      );

    setPlacement(opensAbove ? 'top' : 'bottom');
    setFloatingStyle({
      left,
      maxHeight,
      position: 'fixed',
      top,
      visibility: 'visible',
      width,
    });
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return undefined;
    updatePosition();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(updatePosition) : null;
    if (panelRef.current) observer?.observe(panelRef.current);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, updatePosition]);

  useEffect(() => {
    if (open && unavailable) close({ restoreFocus: true });
  }, [open, unavailable, close]);

  useEffect(() => {
    if (managing && !canManageTags) { setManaging(false); cancelRenameRef.current(); }
  }, [managing, canManageTags]);

  useEffect(() => {
    if (!open) return undefined;
    const closeOnOutside = (event) => {
      if (!rootRef.current?.contains(event.target) && !panelRef.current?.contains(event.target)) {
        close();
      }
    };
    const handleEscape = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (renamingTag) cancelRenameRef.current();
      else if (managing) setManaging(false);
      else close({ restoreFocus: true });
    };
    document.addEventListener('pointerdown', closeOnOutside);
    document.addEventListener('focusin', closeOnOutside);
    document.addEventListener('keydown', handleEscape, true);
    const focusFrame = renamingTag
      ? 0
      : window.requestAnimationFrame(() => panelRef.current?.focus());
    return () => {
      if (focusFrame) window.cancelAnimationFrame(focusFrame);
      document.removeEventListener('pointerdown', closeOnOutside);
      document.removeEventListener('focusin', closeOnOutside);
      document.removeEventListener('keydown', handleEscape, true);
    };
  }, [close, open, renamingTag, managing]);

  const popover = open && typeof document !== 'undefined' && createPortal(
    <section
      ref={panelRef}
      id={panelID}
      className={`cloud-artifact-filter-popover${managing ? ' is-managing' : ''}`}
      role="dialog"
      aria-label={managing ? '管理标签' : '筛选成果'}
      data-cc-focus-group="true"
      data-placement={placement}
      tabIndex={-1}
      style={floatingStyle || {
        left: 0,
        maxHeight: FILTER_POPOVER_MAX_HEIGHT,
        position: 'fixed',
        top: 0,
        visibility: 'hidden',
        width: `min(${FILTER_POPOVER_WIDTH}px, calc(100vw - ${FILTER_POPOVER_GUTTER * 2}px))`,
      }}
    >
      {managing && <div className="cloud-artifact-filter-manage-heading">
        <strong>管理标签</strong>
        <button
          type="button"
          aria-label="关闭标签管理"
          title="关闭"
          onClick={() => close({ restoreFocus: true })}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>}
      {!managing && canSelectCurrent && <fieldset className="cloud-artifact-filter-section cloud-artifact-filter-scope-section" aria-label="成果范围">
        <div className="cloud-artifact-filter-scope-options" data-scope={value}>
          <span className="cloud-artifact-filter-scope-indicator" aria-hidden="true" />
          <label className={value === 'current' ? 'is-selected' : ''}>
            <input
              type="radio"
              name={panelID + '-scope'}
              value="current"
              checked={value === 'current'}
              disabled={!canSelectCurrent}
              onChange={() => onScopeChange('current')}
            />
            <span>当前任务</span>
          </label>
          <label className={value === 'all' ? 'is-selected' : ''}>
            <input
              type="radio"
              name={panelID + '-scope'}
              value="all"
              checked={value === 'all'}
              onChange={() => onScopeChange('all')}
            />
            <span>全部成果</span>
          </label>
        </div>
      </fieldset>}

      <fieldset
        className="cloud-artifact-filter-section cloud-artifact-filter-tags-section"
        aria-label={managing ? '管理标签' : '标签筛选'}
      >
        {!managing && <legend>
          <span>标签筛选</span>
          {selectedTags.length > 0 && <span>{selectedTags.length} 个已选</span>}
        </legend>}
        {showSearch && <input type="search" className="cloud-artifact-filter-search" aria-label="搜索标签"
          placeholder="搜索标签" value={query} onChange={(event) => setQuery(event.target.value)} />}
        {!managing && selectedTags.length > 1 && <p className="cloud-artifact-filter-hint">匹配任一所选标签</p>}
        {tags.length > 0 ? (
          <div className="cloud-artifact-filter-tag-list">
            {filteredTags.map(({ tag, count }) => (
              <div
                className={[
                  'cloud-artifact-filter-tag-item',
                  !managing && selectedTags.includes(tag) ? 'is-selected' : '',
                  renamingTag === tag ? 'is-renaming' : '',
                ].filter(Boolean).join(' ')}
                key={tag}
              >
                {managing && renamingTag === tag ? (
                  <>
                    <input
                      className="cloud-artifact-filter-rename-input"
                      value={renamingDraft}
                      autoFocus
                      maxLength={32}
                      aria-label={'重命名标签 ' + tag}
                      disabled={pendingTag === tag}
                      onChange={(event) => onRenamingDraftChange(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                          event.preventDefault();
                          onSubmitRename();
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="cloud-artifact-filter-tag-action"
                      aria-label="确认重命名"
                      title="确认"
                      disabled={pendingTag === tag || !renamingDraft.trim()}
                      onClick={onSubmitRename}
                    >
                      <Check size={14} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="cloud-artifact-filter-tag-action"
                      aria-label="取消重命名"
                      title="取消"
                      onClick={onCancelRename}
                    >
                      <X size={14} aria-hidden="true" />
                    </button>
                  </>
                ) : (
                  <>
                    {managing ? <span className="cloud-artifact-filter-tag-name" title={tag}>{tag}</span> : <label className="cloud-artifact-filter-tag-choice">
                      <input
                        type="checkbox"
                        checked={selectedTags.includes(tag)}
                        onChange={() => onToggleTag(tag)}
                      />
                      <span className="cloud-artifact-filter-check" aria-hidden="true">
                        {selectedTags.includes(tag) && <Check size={12} />}
                      </span>
                      <span className="cloud-artifact-filter-tag-name" title={tag}>{tag}</span>
                      <span className="cloud-artifact-filter-tag-count">{count}</span>
                    </label>}
                    {managing && canManageTags && (
                      <div className="cloud-artifact-filter-tag-actions">
                        <button
                          type="button"
                          className="cloud-artifact-filter-tag-action"
                          aria-label={'编辑标签 ' + tag}
                          title="重命名标签"
                          onClick={() => onStartRename(tag)}
                        >
                          <Pencil size={14} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="cloud-artifact-filter-tag-action"
                          aria-label={'删除标签 ' + tag}
                          title="从所有成果删除此标签"
                          disabled={pendingTag === tag}
                          onClick={() => {
                            // Keep a connected opener when the portalled delete action disappears.
                            close({ restoreFocus: true });
                            onDeleteTag(tag);
                          }}
                        >
                          <Trash2 size={14} aria-hidden="true" />
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            ))}
            {filteredTags.length === 0 && <p className="cloud-artifact-filter-empty">没有匹配的标签</p>}
          </div>
        ) : (
          <p className="cloud-artifact-filter-empty">暂无标签</p>
        )}
      </fieldset>

      {!managing && (hasFilters || (canManageTags && tags.length > 0)) && (
        <footer className="cloud-artifact-filter-popover-footer">
          {canManageTags && tags.length > 0 && <button type="button" onClick={() => setManaging(true)}>管理标签</button>}
          {hasFilters && <button type="button" onClick={onReset}>清除筛选</button>}
        </footer>
      )}
    </section>,
    document.body,
  );

  return (
    <div className="cloud-artifact-filter" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="cloud-artifact-filter-trigger"
        aria-label={`筛选成果，范围：${scopeLabel}${selectedTags.length > 0 ? `，已选 ${selectedTags.length} 个标签` : ''}`}
        aria-haspopup="dialog"
        aria-disabled={unavailable}
        title={unavailable ? '暂无可用筛选条件' : undefined}
        aria-expanded={open}
        aria-controls={open ? panelID : undefined}
        onClick={() => { if (!unavailable) { if (open) close(); else setOpen(true); } }}
      >
        <ListFilter size={16} aria-hidden="true" />
        <span>筛选</span>
        {activeFilterCount > 0 && <span aria-hidden="true">·</span>}
        {activeFilterCount > 0 && <span className="cloud-artifact-filter-trigger-count">{activeFilterCount}</span>}
      </button>
      {popover}
    </div>
  );
}

function ArtifactTagEditor({ artifact, suggestions, pending, onAdd, onRemove, onClose }) {
  const [draft, setDraft] = React.useState('');
  const currentTags = artifactTagList(artifact);
  const trimmed = draft.trim().slice(0, 32);
  const suggestionItems = suggestions
    .map((item) => item?.tag || item)
    .filter((tag) => (
      tag
      && !currentTags.includes(tag)
      && trimmed
      && tag.toLocaleLowerCase().includes(trimmed.toLocaleLowerCase())
    ))
    .slice(0, 4);
  const submit = () => {
    if (!trimmed || pending || currentTags.length >= 12) return;
    if (currentTags.includes(trimmed)) {
      setDraft('');
      return;
    }
    onAdd(trimmed);
    setDraft('');
  };
  return (
    <div className="cloud-artifact-tag-editor">
      {currentTags.length > 0 && (
        <div className="cloud-artifact-tag-editor-current" aria-label="当前标签">
          {currentTags.map((tag) => (
            <span className="cloud-artifact-tag is-editor" key={tag}>
              {tag}
              <button
                type="button"
                onClick={() => onRemove(tag)}
                disabled={pending}
                aria-label={'移除标签 ' + tag}
                title="移除标签"
              >
                <X size={11} aria-hidden="true" />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="cloud-artifact-tag-editor-compose">
        <div className="cloud-artifact-tag-entry">
          <input
            value={draft}
            placeholder="添加标签…"
            aria-label={'为 ' + artifact.title + ' 添加标签'}
            autoComplete="off"
            spellCheck={false}
            data-cc-focus-group="true"
            maxLength={32}
            disabled={pending || currentTags.length >= 12}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                submit();
              } else if (event.key === 'Escape') {
                event.stopPropagation();
                onClose();
              }
            }}
          />
          <button
            type="button"
            className="cloud-artifact-tag-add"
            onClick={submit}
            disabled={pending || !trimmed || currentTags.length >= 12}
            aria-label="添加标签"
            title="添加标签"
          >
            <Plus size={14} aria-hidden="true" />
          </button>
        </div>
        <button
          type="button"
          className="cloud-artifact-tag-done"
          onClick={onClose}
          disabled={pending}
        >
          完成
        </button>
      </div>
      {suggestionItems.length > 0 && (
        <div className="cloud-artifact-tag-suggestions" aria-label="标签建议">
          {suggestionItems.map((tag) => (
            <button
              type="button"
              key={tag}
              disabled={pending || currentTags.length >= 12}
              onClick={() => {
                onAdd(tag);
                setDraft('');
              }}
              aria-label={'使用标签 ' + tag}
            >
              {tag}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ArtifactSummary({ artifact }) {
  return (
    <>
      <span className={'cloud-artifact-kind-icon application ' + artifact.kind} aria-hidden="true">
        <Cloud size={22} />
      </span>
      <div className="cloud-artifact-copy">
        <h4>{artifact.title}</h4>
        <p>
          {artifactMeta(artifact)
            .map((item, index) => <span key={index}>{item}</span>)}
        </p>
      </div>
    </>
  );
}

function FileSummary({ file, thumbnailURL = '' }) {
  const image = isImageFile(file);
  return (
    <>
      <span className={'cloud-artifact-kind-icon file' + (image ? ' image' : '')} aria-hidden="true">
        {image && <ImageIcon className="cloud-file-image-fallback" size={18} />}
        {image && thumbnailURL ? (
          <img
            src={thumbnailURL}
            alt=""
            loading="lazy"
            decoding="async"
            onError={(event) => {
              event.currentTarget.style.visibility = 'hidden';
            }}
          />
        ) : !image ? <FileText size={18} /> : null}
      </span>
      <div className="cloud-artifact-copy">
        <h4>{file.name}</h4>
        <p>
          {fileMeta(file).map((item) => (
            <span className={'cloud-file-meta-' + item.key} key={item.key}>{item.value}</span>
          ))}
        </p>
      </div>
    </>
  );
}

function HistoricalFileItem({ file, onPreviewFile }) {
  const descriptor = previewFileDescriptor(file);
  const canPreview = Boolean(descriptor?.canPreview);
  const image = isImageFile(file);
  const itemLabel = image ? '图片' : '文件';
  const thumbnailDescriptor = image
    ? previewFileDescriptor({ ...file, url: file.thumbnail || file.url })
    : null;
  const thumbnailURL = thumbnailDescriptor?.canPreview
    ? thumbnailDescriptor.url
    : '';
  const openURL = descriptor?.url || file.url || '';
  const downloadURL = descriptor?.downloadURL || openURL;

  return (
    <article className="cloud-artifact-item cloud-file-item">
      {canPreview ? (
        <button
          type="button"
          className="cloud-artifact-main"
          onClick={() => onPreviewFile?.(file)}
          aria-label={'预览' + itemLabel + ' ' + file.name}
        >
          <FileSummary file={file} thumbnailURL={thumbnailURL} />
        </button>
      ) : (
        <a
          className="cloud-artifact-main"
          href={openURL}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={'在新窗口打开 ' + file.name}
        >
          <FileSummary file={file} thumbnailURL={thumbnailURL} />
          <ExternalLink className="cloud-artifact-open-icon" size={17} aria-hidden="true" />
        </a>
      )}
      {!canPreview && downloadURL && (
        <div className="cloud-artifact-actions">
          <PwaDownloadLink
            href={downloadURL}
            download={file.name || true}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={'下载 ' + file.name}
            title="下载"
          >
            <Download size={17} />
          </PwaDownloadLink>
        </div>
      )}
    </article>
  );
}
