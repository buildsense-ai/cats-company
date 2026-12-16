import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  connectWS,
  disconnectWS,
  hasArtifactPreviewSession,
  reconnectWS,
  sendWSActiveTopic,
  sendWSPageFocus,
  sendWSPageVisibility,
  setToken,
  wsSendArtifactResultReceipt,
} from '../api';
import {
  artifactContextRefFromSnapshot,
  artifactRefFromPreviewFile,
  artifactURLForVersion,
  normalizeArtifactResultDelivery,
  requestArtifactPageContext,
  requestArtifactResultApply,
} from '../artifact-context';
import {
  artifactPreviewCoordinationID,
  artifactViewerLoginURL,
  createArtifactPreviewChannel,
  createArtifactPreviewMessage,
  gatewayApplicationShareURL,
  gatewayPublicCatalogURLs,
  normalizeArtifactPreviewMessage,
  parseArtifactViewerLocation,
  sameArtifactPreviewIdentity,
} from '../artifact-preview-coordinator';
import { createArtifactTaskHost } from '../artifact-task-host';
import { createArtifactRuntimeHost } from '../artifact-runtime-host';
import { useFeedback } from '../components/feedback-system';
import { clearPersistedComposerDrafts } from '../utils/composer-draft-storage';
import { fetchWithRequestError } from '../utils/request-error';
import { createCloudArtifactPreviewFile, previewFileDescriptor } from '../widgets/chat-message';
import ControlledArtifactPreview from '../widgets/controlled-artifact-preview';
import './artifact-fullscreen-viewer.css';

const VIEWER_HEARTBEAT_MS = 2000;
const VIEWER_SNAPSHOT_TIMEOUT_MS = 3000;
// The authenticated and public guest catalogues both decorate the viewer, so a
// gateway or platform that accepts the connection and never answers must not
// leave the page on "connecting" forever. Match the sidebar's bound.
const VIEWER_CATALOG_TIMEOUT_MS = 8000;

// Every domain the gateway serves this application on. The listing carries one
// address per entry, but a launch follows the domain the caller is signed in to,
// so accepting only the listed address rejects a legitimate launch from another
// domain as a foreign origin.
function gatewayAppOrigins(app) {
  const origins = new Set();
  for (const value of [app?.url, ...(Array.isArray(app?.urls) ? app.urls : [])]) {
    try {
      const parsed = new URL(String(value || '').trim());
      if (parsed.protocol === 'https:') origins.add(parsed.origin);
    } catch {
      // A malformed entry contributes no origin.
    }
  }
  return origins;
}

function viewerErrorMessage(error) {
  const code = String(error?.code || error?.message || error || '');
  if (code === 'artifact_viewer_login') return '请先登录，再重新验证这个应用的访问权限。';
  if (code.includes('artifact_not_found')) return '这个应用已经不存在或不可访问。';
  if (code.includes('artifact_viewer_forbidden')) {
    return '这个应用可能是私有的，或当前账号没有访问它的权限。';
  }
  if (code.includes('artifact_viewer_unavailable')) {
    return '这个应用不存在、未公开，或当前账号没有访问权限。';
  }
  if (code.includes('artifact_viewer_agent_mismatch')) {
    return '这个应用与当前会话不匹配，请从原会话重新打开。';
  }
  if (code.includes('artifact_viewer_invalid')) return '这个应用链接不完整。';
  if (code.includes('artifact_viewer_version')) return '指定的应用版本不可用。';
  if (code.includes('artifact_viewer_channel')) return '当前浏览器无法建立应用连接。';
  if (code.includes('artifact_viewer_connection')) return '应用已打开，但暂时无法连接虚拟员工。';
  return '暂时无法打开这个应用。';
}

// The stateless fallback. This viewer URL carries the sharer's conversation and
// the application's owner, so it only works for somebody who is in that
// conversation. Anyone else — a recipient of a shared link, or a visitor with no
// account — would otherwise hit an error. The gateway's own catalog answers
// without any platform identity, so it can still resolve the application's
// public address and show it read-only: no conversation, no task host, no
// annotation bridge.
async function loadGuestApplication(artifactId, signal) {
  for (const catalogURL of gatewayPublicCatalogURLs()) {
    try {
      const response = await fetchWithRequestError(catalogURL, {
        credentials: 'omit',
        signal,
        timeoutMs: VIEWER_CATALOG_TIMEOUT_MS,
      });
      if (!response.ok) continue;
      const body = await response.json();
      const app = (Array.isArray(body?.apps) ? body.apps : [])
        .find((item) => item?.id === artifactId);
      if (!app) continue;
      const url = gatewayApplicationShareURL(app);
      if (!url) continue;
      return { browseURL: url, title: app.title || app.id, guest: true };
    } catch (error) {
      if (signal?.aborted) return null;
      // Try the next domain before giving up.
    }
  }
  return null;
}

export default function ArtifactFullscreenViewer({ location = window.location } = {}) {
  const params = useMemo(
    () => parseArtifactViewerLocation(location),
    [location.pathname, location.search],
  );
  const [attempt, setAttempt] = useState(0);
  const retry = () => setAttempt(value => value + 1);
  if (params?.mode === 'gateway') {
    return <GatewayApplicationViewer key={`${params.topicId}|${params.agentUid}|${params.artifactId}|${attempt}`} params={params} retry={retry} />;
  }
  return <ArtifactFullscreenSession key={`${location.search}|${attempt}`} params={params} retry={retry} />;
}

function ViewerRecovery({ error, params, retry }) {
  return <>
    {error === 'artifact_viewer_login' && <a href={artifactViewerLoginURL(params)}>登录后返回应用</a>}
    {params && <button type="button" onClick={retry}>重试</button>}
    <a href="/?view=apps">返回应用列表</a>
  </>;
}

function GatewayApplicationViewer({ params, retry }) {
  const [loaded, setLoaded] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    let launchedOpenRef = '';
    const controller = new AbortController();
    void Promise.all([
      // The viewer was opened for an application in this conversation, so it
      // asks that Agent's window; the caller's own catalogue alone would miss an
      // application published by the person on the other side.
      api.listArtifactApps(params.agentUid, { agentWindow: true }),
      api.getCloudArtifacts(params.agentUid, 'active', {
        signal: controller.signal,
        timeoutMs: VIEWER_CATALOG_TIMEOUT_MS,
      }),
    ]).then(async ([apps, registry]) => {
      if (cancelled) return;
      const app = (Array.isArray(apps?.apps) ? apps.apps : [])
        .find((item) => item?.id === params.artifactId);
      const artifact = (Array.isArray(registry?.artifacts) ? registry.artifacts : [])
        .find((item) => item?.id === params.artifactId);
      if (!app) {
        // Tag it: "not in the caller's catalogue" may still be a public address
        // reached through a shared link, while a metadata mismatch below must
        // stay closed. Only the former may try the guest catalogue.
        const notFound = new Error('artifact_not_found');
        notFound.code = 'artifact_not_found';
        throw notFound;
      }
      if (artifact && Number(artifact.agent_uid) !== params.agentUid) {
        throw new Error('artifact_viewer_agent_mismatch');
      }
      const version = Number(artifact?.publish_version);
      if (artifact && (!Number.isSafeInteger(version) || version <= 0)) throw new Error('artifact_viewer_version');
      const launch = await api.requestArtifactLaunch({ app: app.id, topic_id: params.topicId });
      const openRef = String(launch?.open_binding?.open_ref || '').trim();
      if (cancelled) {
        if (openRef) void api.revokeArtifactOpenBinding?.(openRef)?.catch?.(() => {});
        return;
      }
      launchedOpenRef = openRef;
      // The server is the source of both URLs; additionally reject unexpected
      // origins/schemes before embedding a frame in the authenticated viewer.
      // The gateway publishes each application on every domain it serves, and
      // the launch URL follows the domain the caller is signed in to — so the
      // address the app was listed under is only one of the acceptable origins.
      const url = new URL(launch?.launch_url);
      if (url.protocol !== 'https:' || !gatewayAppOrigins(app).has(url.origin)) {
        throw new Error('artifact_viewer_invalid');
      }
      if (!artifact) {
        // Gateway-only apps remain browsable, as in the sidebar. Do not invent
        // a platform version or give an unregistered app a task/runtime host.
        setLoaded({ browseURL: url.toString(), title: app.title || app.id });
        return;
      }
      const file = createCloudArtifactPreviewFile({
        ...artifact, url: url.toString(), publish_version: version, agent_uid: params.agentUid,
      });
      setLoaded({ file, params: { ...params, displayedVersion: version } });
    }).catch(async (e) => {
      if (cancelled) return;
      // A shared link lands here. The authenticated path either refuses the
      // recipient (401/403: not in the sharer's conversation) or, now that the
      // catalogue is owner-scoped, answers 200 with a list that simply lacks
      // somebody else's application. Both may try the public guest view, which
      // is read-only and cannot see a private application: the gateway's public
      // catalogue excludes them. Real metadata problems (wrong agent, unusable
      // version, untrusted launch URL) keep their error and stay closed.
      const status = Number(e?.status || 0);
      const notFound = e?.code === 'artifact_not_found';
      if (status === 401 || status === 403 || notFound) {
        const guest = await loadGuestApplication(params.artifactId, controller.signal);
        if (cancelled) return;
        if (guest) {
          setLoaded({ ...guest, anonymous: status === 401, restricted: status === 403 });
          return;
        }
        // The guest catalogue is public and excludes private applications, so
        // nothing public to fall back to is final: say which kind of dead end it
        // was instead of the generic failure, and do not retry the refused path.
        if (status === 403) setError('artifact_viewer_forbidden');
        else if (notFound) setError('artifact_viewer_unavailable');
        else setError('artifact_viewer_login');
        return;
      }
      setError(String(e?.message || 'artifact_not_found'));
    });
    return () => {
      cancelled = true;
      controller.abort();
      if (launchedOpenRef) {
        const refToRevoke = launchedOpenRef;
        launchedOpenRef = '';
        void api.revokeArtifactOpenBinding?.(refToRevoke)?.catch?.(() => {});
      }
    };
  }, [params.topicId, params.agentUid, params.artifactId]);
  if (loaded?.browseURL) return (
    <main className="artifact-fullscreen-viewer artifact-fullscreen-browse-only" aria-label="CatsCo 应用查看器">
      {loaded.guest && (
        <p role="status">
          {loaded.anonymous
            ? <>正在以访客方式浏览公开应用。<a href={artifactViewerLoginURL(params)}>登录后返回应用</a></>
            : <>{loaded.restricted ? '当前账号无权访问原会话' : '当前账号的目录中没有此应用'}，仅以访客方式浏览公开内容。<a href="/?view=apps">返回应用列表</a></>}
        </p>
      )}
      <iframe className="artifact-fullscreen-viewer-frame" title={loaded.title} src={loaded.browseURL}
        sandbox="allow-scripts allow-forms allow-same-origin allow-popups allow-modals allow-downloads" referrerPolicy="no-referrer" />
    </main>
  );
  if (loaded) return <ArtifactFullscreenSession params={loaded.params} gatewayFile={loaded.file} retry={retry} />;
  return (
    <main className="artifact-fullscreen-viewer" aria-label="CatsCo 应用查看器">
      <div className={`artifact-fullscreen-viewer-state${error ? ' is-error' : ''}`} role={error ? 'alert' : 'status'}>
        <strong>{error ? viewerErrorMessage(error) : '正在连接应用…'}</strong>
        {error && <ViewerRecovery error={error} params={params} retry={retry} />}
      </div>
    </main>
  );
}

function ArtifactFullscreenSession({ params, gatewayFile = null, retry }) {
  const feedback = useFeedback();
  const independent = Boolean(gatewayFile);
  const identity = params ? {
    topicId: params.topicId,
    agentUid: params.agentUid,
    artifactId: params.artifactId,
    displayedVersion: params.displayedVersion,
  } : null;
  const identityKey = identity
    ? `${identity.topicId}|${identity.agentUid}|${identity.artifactId}|${identity.displayedVersion}`
    : '';
  const viewerIdRef = useRef(artifactPreviewCoordinationID('viewer'));
  const viewerRef = useRef(null);
  const channelRef = useRef(null);
  const bindingRef = useRef(null);
  const fileRef = useRef(null);
  const snapshotRef = useRef(null);
  const taskHostRef = useRef(null);
  const runtimeHostRef = useRef(null);
  const taskFeedbackRef = useRef(feedback);
  const captureQueueRef = useRef(Promise.resolve());
  const coordinationHandlerRef = useRef(null);
  const resultHandlerRef = useRef(null);
  const recoverWSRef = useRef(null);
  const readyAttemptRef = useRef(false);
  const readyRef = useRef(false);
  const releasedRef = useRef(false);
  const sessionEpochRef = useRef(0);
  const [file, setFile] = useState(null);
  const [loading, setLoading] = useState(Boolean(params));
  const [error, setError] = useState(params ? '' : 'artifact_viewer_invalid');
  const [frameReady, setFrameReady] = useState(false);
  // A close and a new session can arrive in one render while the sidebar
  // is still acknowledging the last snapshot. Each needs its own handshake.
  const [sessionEpoch, setSessionEpoch] = useState(null);
  const [viewerPhase, setViewerPhase] = useState('opening');
  const ready = viewerPhase === 'ready';
  const [released, setReleased] = useState(false);
  fileRef.current = file;
  taskFeedbackRef.current = feedback;
  const descriptor = useMemo(() => previewFileDescriptor(file), [file]);

  const postCoordination = useCallback((type, extra = {}) => {
    if (!identity || !channelRef.current) return false;
    const message = createArtifactPreviewMessage(type, identity, {
      viewer_id: viewerIdRef.current,
      handoff_id: params?.handoffId,
      sent_at: Date.now(),
      ...extra,
    });
    if (!message) return false;
    try {
      channelRef.current.postMessage(message);
      return true;
    } catch {
      return false;
    }
  }, [identityKey, params?.handoffId]);

  const invalidateCurrentSnapshot = useCallback(() => {
    const contextRef = String(snapshotRef.current?.contextRef || '');
    snapshotRef.current = null;
    if (!contextRef) return;
    api.invalidateArtifactContextSnapshot(contextRef, {
      timeoutMs: VIEWER_SNAPSHOT_TIMEOUT_MS,
    }).catch(() => {});
  }, []);

  const captureSnapshotNow = useCallback(async () => {
    if (!identity || releasedRef.current || !hasArtifactPreviewSession()) return '';
    const sessionEpoch = sessionEpochRef.current;
    const currentFile = file;
    const binding = bindingRef.current;
    const artifactRef = artifactRefFromPreviewFile(currentFile, identity.agentUid);
    if (!currentFile || !binding || !artifactRef
      || binding.artifactId !== identity.artifactId
      || Number(binding.agentUid || 0) !== identity.agentUid
      || Number(artifactRef.displayed_version || 0) !== identity.displayedVersion) return '';

    const pageContext = await requestArtifactPageContext(binding, artifactRef);
    if (releasedRef.current
      || sessionEpochRef.current !== sessionEpoch
      || !hasArtifactPreviewSession()
      || bindingRef.current !== binding) return '';
    let response;
    try {
      response = await api.createArtifactContextSnapshot({
        topic_id: identity.topicId,
        artifact_ref: artifactRef,
        ...(pageContext ? { page_context: pageContext } : {}),
      }, { timeoutMs: VIEWER_SNAPSHOT_TIMEOUT_MS });
    } catch {
      return '';
    }
    const contextRef = artifactContextRefFromSnapshot(response);
    if (!contextRef
      || releasedRef.current
      || sessionEpochRef.current !== sessionEpoch
      || !hasArtifactPreviewSession()
      || bindingRef.current !== binding) {
      if (contextRef) {
        api.invalidateArtifactContextSnapshot(contextRef, {
          timeoutMs: VIEWER_SNAPSHOT_TIMEOUT_MS,
        }).catch(() => {});
      }
      return '';
    }
    snapshotRef.current = {
      contextRef,
      identity,
      binding,
    };
    return contextRef;
  }, [file, identityKey]);

  const captureSnapshot = useCallback(() => {
    const run = captureQueueRef.current
      .catch(() => undefined)
      .then(() => captureSnapshotNow());
    captureQueueRef.current = run.then(() => undefined, () => undefined);
    return run;
  }, [captureSnapshotNow]);

  const releaseViewer = useCallback((reason = 'sidebar_claimed') => {
    if (releasedRef.current) return;
    releasedRef.current = true;
    sessionEpochRef.current += 1;
    readyAttemptRef.current = false;
    readyRef.current = false;
    setViewerPhase('opening');
    setSessionEpoch(null);
    setError('');
    setReleased(true);
    taskHostRef.current?.deactivate();
    runtimeHostRef.current?.deactivate();
    invalidateCurrentSnapshot();
    postCoordination('viewer_released', { error: reason });
    disconnectWS();
  }, [invalidateCurrentSnapshot, postCoordination]);

  const handleArtifactResult = useCallback(async (value) => {
    if (!identity || releasedRef.current || !readyRef.current) return;
    const delivery = normalizeArtifactResultDelivery(value);
    if (delivery?.taskId) {
      await taskHostRef.current?.handleResultDelivery(value);
      return;
    }
    const snapshot = snapshotRef.current;
    const binding = bindingRef.current;
    if (!delivery || !snapshot || !binding
      || snapshot.contextRef !== delivery.contextRef
      || delivery.topicId !== identity.topicId
      || delivery.agentUid !== identity.agentUid
      || delivery.artifactId !== identity.artifactId
      || delivery.displayedVersion !== identity.displayedVersion
      || snapshot.binding !== binding) return;

    const receipt = await requestArtifactResultApply(binding, delivery);
    if (!receipt || releasedRef.current
      || snapshotRef.current !== snapshot
      || bindingRef.current !== binding) return;
    wsSendArtifactResultReceipt({
      type: 'receipt',
      origin_node_id: delivery.originNodeId,
      context_ref: delivery.contextRef,
      writeback_ref: delivery.writebackRef,
      topic_id: delivery.topicId,
      agent_uid: String(delivery.agentUid),
      artifact_id: delivery.artifactId,
      displayed_version: delivery.displayedVersion,
      result_id: delivery.resultId,
      receipt,
    });
  }, [identityKey]);
  resultHandlerRef.current = handleArtifactResult;

  useEffect(() => {
    if (!identity) return undefined;
    const getCurrentSession = () => {
      const currentFile = fileRef.current;
      const binding = bindingRef.current;
      const artifactRef = artifactRefFromPreviewFile(currentFile, identity.agentUid);
      if (releasedRef.current || !readyRef.current || !hasArtifactPreviewSession()
        || !currentFile || !binding || !artifactRef
        || binding.artifactId !== identity.artifactId
        || Number(binding.agentUid || 0) !== identity.agentUid
        || Number(artifactRef.displayed_version || 0) !== identity.displayedVersion) return null;
      return {
        token: binding,
        identityKey,
        topicId: identity.topicId,
        topicGeneration: 0,
        agentUid: identity.agentUid,
        artifactId: identity.artifactId,
        displayedVersion: identity.displayedVersion,
        artifactRef,
        binding,
      };
    };
    const host = createArtifactTaskHost({
      getCurrentSession,
      confirmTask: () => taskFeedbackRef.current.confirm({
        title: '发送给虚拟员工？',
        message: '该应用希望把你刚才的操作作为一条新消息交给当前虚拟员工处理。',
        confirmLabel: '确认发送',
        cancelLabel: '取消',
      }),
    });
    const runtimeHost = createArtifactRuntimeHost({ getCurrentSession });
    taskHostRef.current = host;
    runtimeHostRef.current = runtimeHost;
    window.addEventListener('message', host.handleWindowMessage);
    window.addEventListener('message', runtimeHost.handleWindowMessage);
    if (readyRef.current) host.connect(bindingRef.current);
    return () => {
      window.removeEventListener('message', host.handleWindowMessage);
      window.removeEventListener('message', runtimeHost.handleWindowMessage);
      host.dispose();
      runtimeHost.dispose();
      if (taskHostRef.current === host) taskHostRef.current = null;
      if (runtimeHostRef.current === runtimeHost) runtimeHostRef.current = null;
    };
  }, [identityKey]);

  coordinationHandlerRef.current = async (rawMessage) => {
    const message = normalizeArtifactPreviewMessage(rawMessage);
    if (!message
      || !identity
      || message.handoffId !== params?.handoffId
      || !sameArtifactPreviewIdentity(message, identity)) return;
    if (message.type === 'sidebar_claimed') {
      if (message.viewerId && message.viewerId !== viewerIdRef.current) return;
      releaseViewer();
      return;
    }
    if (message.type === 'viewer_rejected') {
      if (message.viewerId !== viewerIdRef.current) return;
      releaseViewer(message.error || 'viewer_rejected');
      return;
    }
    if (message.type === 'viewer_accepted') {
      if (message.viewerId !== viewerIdRef.current
        || releasedRef.current
        || !readyAttemptRef.current
        || !snapshotRef.current
        || !bindingRef.current
        || snapshotRef.current.binding !== bindingRef.current
        // Older sidebar tabs can acknowledge without echoing a snapshot.
        || (message.contextRef && message.contextRef !== snapshotRef.current.contextRef)
        || !hasArtifactPreviewSession()) return;
      readyAttemptRef.current = false;
      readyRef.current = true;
      setViewerPhase('ready');
      taskHostRef.current?.resume();
      runtimeHostRef.current?.resume();
      taskHostRef.current?.connect(bindingRef.current);
      return;
    }
    if (message.type === 'request_current_preview') {
      if (message.viewerId === viewerIdRef.current
        && message.requestId
        && readyRef.current
        && !releasedRef.current) {
        postCoordination('current_preview', {
          request_id: message.requestId,
          context_ref: snapshotRef.current?.contextRef || '',
        });
      }
      return;
    }
    if (message.type !== 'context_request'
      || message.viewerId !== viewerIdRef.current
      || !message.requestId
      || releasedRef.current
      || !readyRef.current) return;
    const contextRef = await captureSnapshot();
    postCoordination('context_response', {
      request_id: message.requestId,
      context_ref: contextRef,
      ...(contextRef ? {} : { error: 'artifact_context_unavailable' }),
    });
  };

  useEffect(() => {
    if (!identity) return undefined;
    if (gatewayFile) {
      document.title = `${gatewayFile.name || identity.artifactId} - CatsCo`;
      setFile(gatewayFile);
      setLoading(false);
      return undefined;
    }
    let cancelled = false;
    setLoading(true);
    setError('');
    const controller = new AbortController();
    api.getCloudArtifacts(identity.agentUid, 'active', { signal: controller.signal, timeoutMs: VIEWER_CATALOG_TIMEOUT_MS })
      .then((response) => {
        if (cancelled) return;
        const artifact = (Array.isArray(response?.artifacts) ? response.artifacts : [])
          .find((item) => String(item?.id || '') === identity.artifactId);
        if (artifact?.agent_uid && Number(artifact.agent_uid) !== identity.agentUid) {
          throw new Error('artifact_viewer_agent_mismatch');
        }
        const latestVersion = Number(artifact?.publish_version || 0);
        if (!artifact) throw new Error('artifact_not_found');
        if (!Number.isSafeInteger(latestVersion) || latestVersion <= 0 || identity.displayedVersion > latestVersion) {
          throw new Error('artifact_viewer_version');
        }
        const exactURL = artifactURLForVersion(artifact.url, identity.displayedVersion);
        if (!exactURL) throw new Error('artifact_viewer_version');
        const previewFile = createCloudArtifactPreviewFile({
          ...artifact,
          url: exactURL,
          publish_version: identity.displayedVersion,
          agent_uid: identity.agentUid,
        });
        if (!artifactRefFromPreviewFile(previewFile, identity.agentUid)) {
          throw new Error('artifact_viewer_invalid');
        }
        document.title = `${artifact.title || artifact.id} - CatsCo`;
        setFile(previewFile);
      })
      .catch((loadError) => {
        if (!cancelled) setError(loadError?.status === 401 ? 'artifact_viewer_login'
          : loadError?.status === 403 ? 'artifact_viewer_forbidden'
            : String(loadError?.message || 'artifact_viewer_network'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [gatewayFile, identityKey]);

  useEffect(() => {
    if (!identity || independent) return undefined;
    const channel = createArtifactPreviewChannel();
    if (!channel) {
      setError('artifact_viewer_channel');
      return undefined;
    }
    channelRef.current = channel;
    channel.onmessage = (event) => {
      void coordinationHandlerRef.current?.(event.data);
    };
    postCoordination('viewer_hello');
    return () => {
      postCoordination('viewer_closed');
      channel.onmessage = null;
      channel.close();
      if (channelRef.current === channel) channelRef.current = null;
    };
  }, [identityKey, independent, postCoordination]);

  useEffect(() => {
    if (!identity) return undefined;
    const suspendViewerSession = () => {
      const wasAnnounced = readyAttemptRef.current || readyRef.current;
      sessionEpochRef.current += 1;
      readyAttemptRef.current = false;
      readyRef.current = false;
      // A socket interruption suspends the hosts, but the accepted document
      // stays mounted. Repeated connection attempts must not cover it again.
      setViewerPhase(phase => phase === 'ready' ? 'reconnecting' : phase);
      setSessionEpoch(null);
      taskHostRef.current?.suspend();
      runtimeHostRef.current?.suspend();
      invalidateCurrentSnapshot();
      if (wasAnnounced) postCoordination('viewer_closed', { error: 'connection_lost' });
    };
    const handleWSMessage = (message) => {
      if (message?._type === 'ws_auth_expired') {
        suspendViewerSession();
        setToken(null);
        clearPersistedComposerDrafts();
        setError('artifact_viewer_login');
        return;
      }
      if (message?._type === 'ws_close' || message?._type === 'ws_connecting') {
        suspendViewerSession();
      } else if (hasArtifactPreviewSession()) {
        setSessionEpoch(sessionEpochRef.current);
      }
      if (message?.artifact_result) {
        void resultHandlerRef.current?.(message.artifact_result);
      }
    };
    sendWSActiveTopic(identity.topicId);
    connectWS(handleWSMessage);

    const recover = (force = false) => {
      if (releasedRef.current) return;
      if (document.visibilityState !== 'visible' || navigator.onLine === false) return;
      if (force) reconnectWS(handleWSMessage);
      else connectWS(handleWSMessage);
    };
    recoverWSRef.current = recover;
    const handleVisibility = () => {
      if (releasedRef.current) return;
      sendWSPageVisibility(document.visibilityState);
      sendWSPageFocus(document.visibilityState === 'visible' && document.hasFocus());
      if (document.visibilityState === 'visible') recover(false);
    };
    const handleFocus = () => {
      if (releasedRef.current) return;
      sendWSPageFocus(true);
      recover(false);
    };
    const handleBlur = () => {
      if (!releasedRef.current) sendWSPageFocus(false);
    };
    const handleOnline = () => recover(true);
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('blur', handleBlur);
    window.addEventListener('online', handleOnline);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('online', handleOnline);
      if (recoverWSRef.current === recover) recoverWSRef.current = null;
      disconnectWS();
    };
  }, [identityKey, invalidateCurrentSnapshot, postCoordination]);

  useEffect(() => {
    if (!identity || !file || !frameReady || sessionEpoch !== sessionEpochRef.current || error
      || released || readyAttemptRef.current || readyRef.current) return;
    readyAttemptRef.current = true;
    void captureSnapshot().then((contextRef) => {
      if (sessionEpochRef.current !== sessionEpoch) return;
      if (!contextRef || releasedRef.current) {
        readyAttemptRef.current = false;
        setError('artifact_viewer_connection');
        return;
      }
      if (independent) {
        // Gateway views do not take over ordinary chat context. Their own
        // authenticated socket and validated snapshot authorize this binding;
        // no opener/sidebar acknowledgement is required.
        readyAttemptRef.current = false;
        readyRef.current = true;
        setViewerPhase('ready');
        taskHostRef.current?.resume();
        runtimeHostRef.current?.resume();
        taskHostRef.current?.connect(bindingRef.current);
      } else if (!postCoordination('viewer_ready', { context_ref: contextRef })) {
        readyAttemptRef.current = false;
        setError('artifact_viewer_connection');
      }
    });
  }, [captureSnapshot, error, file, frameReady, identityKey, independent, postCoordination, released, sessionEpoch]);

  useEffect(() => {
    if (!ready || released || !identity || independent) return undefined;
    const heartbeat = () => postCoordination('viewer_heartbeat', {
      context_ref: snapshotRef.current?.contextRef || '',
    });
    heartbeat();
    const timer = window.setInterval(heartbeat, VIEWER_HEARTBEAT_MS);
    return () => window.clearInterval(timer);
  }, [identityKey, independent, postCoordination, ready, released]);

  useEffect(() => {
    const handlePageHide = (event) => {
      if (event.persisted) {
        sessionEpochRef.current += 1;
        captureQueueRef.current = Promise.resolve();
        readyAttemptRef.current = false;
        readyRef.current = false;
        setViewerPhase('opening');
        setSessionEpoch(null);
        taskHostRef.current?.suspend();
        runtimeHostRef.current?.suspend();
        postCoordination('viewer_closed', { error: 'bfcache' });
        invalidateCurrentSnapshot();
        return;
      }
      postCoordination('viewer_closed');
      taskHostRef.current?.deactivate();
      runtimeHostRef.current?.deactivate();
      invalidateCurrentSnapshot();
    };
    const handlePageShow = (event) => {
      if (!event.persisted || releasedRef.current) return;
      setError('');
      postCoordination('viewer_hello');
      recoverWSRef.current?.(true);
    };
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('pageshow', handlePageShow);
    return () => {
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('pageshow', handlePageShow);
      invalidateCurrentSnapshot();
    };
  }, [invalidateCurrentSnapshot, postCoordination]);

  const handleBindingChange = useCallback((binding) => {
    bindingRef.current = binding;
    setFrameReady(Boolean(binding));
    if (!binding) {
      taskHostRef.current?.deactivate();
      runtimeHostRef.current?.deactivate();
    } else if (readyRef.current) {
      runtimeHostRef.current?.resume();
      taskHostRef.current?.connect(binding);
    }
  }, []);

  // Keep listening for a late acknowledgement. A timed-out handoff must
  // never mark this tab ready or take over the caller's session by itself.
  const [stalled, setStalled] = useState(false);
  useEffect(() => {
    if (ready || released || error) { setStalled(false); return; }
    const timer = window.setTimeout(() => setStalled(true), VIEWER_CATALOG_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [ready, released, error]);

  const reconnecting = viewerPhase === 'reconnecting' && frameReady && !stalled && !loading && !error && !released;
  const interactive = ready && !error;
  useLayoutEffect(() => {
    // An already focused cross-origin frame can keep receiving keystrokes
    // after its container becomes inert. Leave other controls' focus alone.
    const focused = document.activeElement;
    if (!interactive && focused?.tagName === 'IFRAME' && viewerRef.current?.contains(focused)) {
      viewerRef.current.focus({ preventScroll: true });
    }
  }, [interactive]);

  return (
    <main ref={viewerRef} tabIndex={-1} className="artifact-fullscreen-viewer" aria-label="CatsCo 应用查看器">
      {file && !released && (
        <div className="artifact-fullscreen-document" inert={interactive ? undefined : ''}>
          <ControlledArtifactPreview
            file={file}
            descriptor={descriptor}
            allowDownloads={Boolean(gatewayFile)}
            className="artifact-fullscreen-viewer-frame"
            title={file.name || 'CatsCo Artifact'}
            onBindingChange={handleBindingChange}
            onError={() => setError('artifact_viewer_connection')}
          />
        </div>
      )}
      {reconnecting && (
        <div className="artifact-fullscreen-reconnecting" role="status">
          <span>正在重连，暂时无法操作</span>
        </div>
      )}
      {!released && !error && (loading || (file && !ready && !reconnecting)) && (
        <div className="artifact-fullscreen-viewer-state" role="status">
          <span className="artifact-fullscreen-viewer-spinner" aria-hidden="true" />
          {stalled ? <>
            <strong>{loading ? '读取应用超时。' : !frameReady || sessionEpoch === null ? '暂时无法建立应用连接。' : '等待原窗口确认超时，请从原会话重新打开。'}</strong>
            <ViewerRecovery params={params} retry={retry} />
          </> : <span>正在打开应用…</span>}
        </div>
      )}
      {error && (
        <div className="artifact-fullscreen-viewer-state is-error" role="alert">
          <strong>{viewerErrorMessage(error)}</strong>
          <ViewerRecovery params={params} error={error} retry={retry} />
          <button type="button" onClick={() => window.close()}>关闭此页</button>
        </div>
      )}
      {released && (
        <div className="artifact-fullscreen-viewer-state" role="status">
          <strong>应用已经回到对话侧边栏。</strong>
          <a href="/?view=apps">返回应用列表</a>
          <button type="button" onClick={() => window.close()}>关闭此页</button>
        </div>
      )}
    </main>
  );
}
