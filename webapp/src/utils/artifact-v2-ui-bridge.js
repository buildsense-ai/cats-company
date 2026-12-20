import { MAX_WEBMCP_PAYLOAD_BYTES } from '../gateway-webmcp.js';

export { MAX_WEBMCP_PAYLOAD_BYTES };

export const ARTIFACT_UI_BRIDGE_PROTOCOL = 'artifact.ui-bridge.v1';
export const ARTIFACT_UI_BRIDGE_MOTION_STORAGE_KEY = 'catsco.uiBridge.motionMode';

export const ARTIFACT_UI_BRIDGE_DEFAULT_TOOLS = Object.freeze([
  Object.freeze({
    name: 'ui.snapshot',
    description: 'Inspect visible interactive elements on the active sidebar page',
  }),
  Object.freeze({
    name: 'ui.act',
    description: 'Execute a visible UI action on the active sidebar page',
  }),
  Object.freeze({
    name: 'ui.diagnostics',
    description: 'Read recent sanitized console and network errors from the active sidebar page',
  }),
]);

const utf8Encoder = typeof TextEncoder === 'function' ? new TextEncoder() : null;

function utf8ByteLength(str) {
  if (typeof str !== 'string') return 0;
  if (utf8Encoder) return utf8Encoder.encode(str).length;
  let bytes = 0;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function exactOrigin(value) {
  if (typeof value !== 'string' || !value) return '';
  try {
    const parsed = new URL(value);
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.origin === value
      ? value
      : '';
  } catch {
    return '';
  }
}

function mintNonce() {
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function normalizeUiBridgeMotionMode(mode) {
  return mode === 'fast' ? 'fast' : 'smooth';
}

function resolveStorage(storageRef) {
  if (storageRef) return storageRef;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function readUiBridgeMotionMode(storageRef) {
  const storage = resolveStorage(storageRef);
  if (!storage || typeof storage.getItem !== 'function') return 'smooth';
  try {
    return normalizeUiBridgeMotionMode(storage.getItem(ARTIFACT_UI_BRIDGE_MOTION_STORAGE_KEY));
  } catch {
    return 'smooth';
  }
}

export function writeUiBridgeMotionMode(mode, storageRef) {
  const normalized = normalizeUiBridgeMotionMode(mode);
  const storage = resolveStorage(storageRef);
  if (storage && typeof storage.setItem === 'function') {
    try {
      storage.setItem(ARTIFACT_UI_BRIDGE_MOTION_STORAGE_KEY, normalized);
    } catch {
      // Ignore private-browsing or quota storage failures.
    }
  }
  return normalized;
}

function resolveToolsForCapabilities(capabilities) {
  if (!Array.isArray(capabilities) || capabilities.length === 0) {
    return ARTIFACT_UI_BRIDGE_DEFAULT_TOOLS.map((tool) => ({ ...tool }));
  }
  const allowed = new Set(capabilities.filter((item) => typeof item === 'string'));
  const matched = ARTIFACT_UI_BRIDGE_DEFAULT_TOOLS.filter((tool) => allowed.has(tool.name));
  const source = matched.length > 0 ? matched : ARTIFACT_UI_BRIDGE_DEFAULT_TOOLS;
  return source.map((tool) => ({ ...tool }));
}

function buildErrorToolResult({ openRef, bridgeId, callId, code, message }) {
  const payload = {
    type: 'tool_result',
    bridge_id: bridgeId,
    call_id: callId,
    is_error: true,
    content: [{ type: 'text', text: message }],
    error: { code, message },
  };
  if (openRef) {
    payload.open_ref = openRef;
  }
  return payload;
}

function buildToolResultPayload({ openRef, bridgeId, callId, data }) {
  const ok = data.ok === true;
  const reply = {
    type: 'tool_result',
    open_ref: openRef,
    bridge_id: bridgeId,
    call_id: callId,
    is_error: !ok,
    content: [{ type: 'text', text: '' }],
  };

  if (ok) {
    if (data.data === undefined) {
      reply.content = [{ type: 'text', text: '{"ok":true}' }];
    } else if (typeof data.data === 'string') {
      reply.content = [{ type: 'text', text: data.data }];
    } else {
      let serialized = '{"ok":true}';
      try {
        serialized = JSON.stringify(data.data);
      } catch {
        serialized = '{"ok":true}';
      }
      reply.content = [{ type: 'text', text: serialized }];
      if (isPlainObject(data.data)) {
        reply.structured_content = data.data;
      }
    }
  } else {
    const errCode = typeof data.error?.code === 'string' && data.error.code.trim()
      ? data.error.code.trim()
      : 'ui_bridge_error';
    const errMsg = typeof data.error?.message === 'string' && data.error.message.trim()
      ? data.error.message.trim()
      : 'UI Bridge call failed';
    reply.error = { code: errCode, message: errMsg };
    if (isPlainObject(data.data)) {
      reply.structured_content = data.data;
      let serialized = errMsg;
      try {
        serialized = JSON.stringify({ error: reply.error, ...data.data });
      } catch {
        serialized = errMsg;
      }
      reply.content = [{ type: 'text', text: serialized }];
    } else {
      reply.content = [{ type: 'text', text: errMsg }];
    }
  }

  let serializedBytes = Infinity;
  let contentStructuredBytes = Infinity;
  try {
    serializedBytes = utf8ByteLength(JSON.stringify(reply));
    const contentBytes = utf8ByteLength(JSON.stringify(reply.content));
    const structuredBytes = reply.structured_content !== undefined
      ? utf8ByteLength(JSON.stringify(reply.structured_content))
      : 0;
    contentStructuredBytes = contentBytes + structuredBytes;
  } catch {
    serializedBytes = Infinity;
    contentStructuredBytes = Infinity;
  }

  if (serializedBytes > MAX_WEBMCP_PAYLOAD_BYTES || contentStructuredBytes > MAX_WEBMCP_PAYLOAD_BYTES) {
    return buildErrorToolResult({
      openRef,
      bridgeId,
      callId,
      code: 'result_too_large',
      message: `Tool result exceeds maximum payload size (${MAX_WEBMCP_PAYLOAD_BYTES} bytes)`,
    });
  }
  return reply;
}

export function createArtifactV2UiBridgeHost({
  sendWS,
  windowRef = typeof window !== 'undefined' ? window : null,
  storageRef,
  onStateChange,
  onTakeover,
  connectRetryMs = 500,
  maxConnectAttempts = 12,
} = {}) {
  const subscribers = new Set();
  if (typeof onStateChange === 'function') {
    subscribers.add(onStateChange);
  }

  const state = {
    disposed: false,
    session: null,
    pendingCalls: new Map(),
    visualActiveCallIds: new Set(),
    motionMode: readUiBridgeMotionMode(storageRef),
    retryTimer: null,
    signalCleanup: null,
    lastEvent: 'init',
  };

  function getSnapshot() {
    const current = state.session;
    return {
      active: Boolean(current),
      ready: Boolean(current?.ready),
      activeOpCount: state.visualActiveCallIds.size,
      motionMode: state.motionMode,
      lastEvent: state.lastEvent,
      appId: current?.appId || '',
      topicId: current?.topicId || '',
      pageTitle: current?.pageTitle || '',
      pageUrl: current?.pageUrl || '',
    };
  }

  function emitState(eventName) {
    state.lastEvent = eventName;
    const snapshot = getSnapshot();
    for (const listener of [...subscribers]) {
      try {
        listener(snapshot);
      } catch {
        // Isolate subscriber errors.
      }
    }
  }

  function clearRetry() {
    if (state.retryTimer) {
      clearTimeout(state.retryTimer);
      state.retryTimer = null;
    }
  }

  function clearSignal() {
    if (state.signalCleanup) {
      state.signalCleanup();
      state.signalCleanup = null;
    }
  }

  function safeSendWS(payload) {
    if (typeof sendWS !== 'function') return;
    try {
      sendWS(payload);
    } catch {
      // Ignore transient WS send errors.
    }
  }

  function postToFrame(frame, targetOrigin, payload) {
    try {
      frame?.contentWindow?.postMessage(payload, targetOrigin);
      return true;
    } catch {
      return false;
    }
  }

  function failPendingCalls(reasonMessage) {
    const entries = [...state.pendingCalls.entries()];
    state.pendingCalls.clear();
    state.visualActiveCallIds.clear();
    const openRef = state.session?.openRef || '';
    for (const [callId, pending] of entries) {
      safeSendWS(buildErrorToolResult({
        openRef,
        bridgeId: pending.bridgeId,
        callId,
        code: 'page_not_open',
        message: reasonMessage,
      }));
    }
  }

  function buildConnectPayload(current) {
    const payload = {
      protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
      type: 'bridge.connect',
      nonce: current.nonce,
      motion_mode: state.motionMode,
    };
    if (current.actorLabel) {
      payload.actor_label = current.actorLabel;
    }
    return payload;
  }

  function sendConnectAttempt() {
    const current = state.session;
    if (!current || state.disposed || current.ready) return;
    postToFrame(current.frame, current.appOrigin, buildConnectPayload(current));
    current.attempts += 1;
    if (current.attempts < maxConnectAttempts) {
      state.retryTimer = setTimeout(sendConnectAttempt, connectRetryMs);
    }
  }

  function deactivate(reason = 'deactivated') {
    clearRetry();
    clearSignal();
    const prev = state.session;
    if (
      prev
      && prev.frame
      && prev.nonce
      && prev.appOrigin
      && (state.visualActiveCallIds.size > 0 || state.pendingCalls.size > 0)
    ) {
      postToFrame(prev.frame, prev.appOrigin, {
        protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
        type: 'bridge.abort',
        nonce: prev.nonce,
        reason: 'host_cancel',
      });
    }
    failPendingCalls('Artifact page closed');
    state.session = null;
    if (prev && prev.synced) {
      safeSendWS({
        type: 'detach',
        open_ref: prev.openRef,
        reason,
      });
    }
    if (prev) {
      emitState('deactivated');
    }
  }

  function activate({ frame, openBinding, signal, actorLabel = '' } = {}) {
    deactivate('rebind');
    if (state.disposed) return false;
    const openRef = typeof openBinding?.open_ref === 'string' ? openBinding.open_ref.trim() : '';
    const appId = typeof openBinding?.app_id === 'string' ? openBinding.app_id.trim() : '';
    const topicId = typeof openBinding?.topic_id === 'string' ? openBinding.topic_id.trim() : '';
    const appOrigin = exactOrigin(openBinding?.app_origin);
    if (!frame?.contentWindow || !openRef || !appId || !topicId || !appOrigin) {
      return false;
    }
    if (signal?.aborted) return false;

    state.motionMode = readUiBridgeMotionMode(storageRef);
    state.session = {
      frame,
      openRef,
      appId,
      topicId,
      appOrigin,
      actorLabel: typeof actorLabel === 'string' ? actorLabel.trim() : '',
      nonce: mintNonce(),
      ready: false,
      synced: false,
      tools: ARTIFACT_UI_BRIDGE_DEFAULT_TOOLS.map((tool) => ({ ...tool })),
      attempts: 0,
      pageTitle: '',
      pageUrl: '',
    };

    if (signal && typeof signal.addEventListener === 'function') {
      const onAbort = () => deactivate('open_binding_aborted');
      signal.addEventListener('abort', onAbort, { once: true });
      state.signalCleanup = () => signal.removeEventListener('abort', onAbort);
    }

    emitState('activated');
    sendConnectAttempt();
    return true;
  }

  function setMotionMode(mode) {
    const nextMode = writeUiBridgeMotionMode(mode, storageRef);
    state.motionMode = nextMode;
    const current = state.session;
    if (current && !state.disposed && current.ready) {
      const payload = {
        protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
        type: 'bridge.config',
        nonce: current.nonce,
        motion_mode: nextMode,
      };
      if (current.actorLabel) {
        payload.actor_label = current.actorLabel;
      }
      postToFrame(current.frame, current.appOrigin, payload);
    }
    emitState('motion_mode');
    return nextMode;
  }

  function takeover(reason = 'user_takeover') {
    const normalizedReason = typeof reason === 'string' && reason.trim() ? reason.trim() : 'user_takeover';
    state.visualActiveCallIds.clear();
    const current = state.session;
    if (current && !state.disposed) {
      postToFrame(current.frame, current.appOrigin, {
        protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
        type: 'bridge.abort',
        nonce: current.nonce,
        reason: normalizedReason,
      });
    }
    emitState('takeover');
    if (typeof onTakeover === 'function') {
      try {
        onTakeover({ source: 'host', reason: normalizedReason });
      } catch {
        // Ignore callback errors.
      }
    }
  }

  function handleWindowMessage(event) {
    if (state.disposed) return;
    const current = state.session;
    if (!current) return;
    if (event.source !== current.frame?.contentWindow) return;
    if (event.origin !== current.appOrigin) return;
    const data = event.data;
    if (!isPlainObject(data) || data.protocol !== ARTIFACT_UI_BRIDGE_PROTOCOL) return;

    if (data.type === 'bridge.announce') {
      clearRetry();
      if (current.ready) {
        failPendingCalls('Artifact page navigated');
        current.ready = false;
      }
      current.nonce = mintNonce();
      current.attempts = 0;
      if (typeof data.title === 'string') current.pageTitle = data.title;
      if (typeof data.url === 'string') current.pageUrl = data.url;
      state.motionMode = readUiBridgeMotionMode(storageRef);
      emitState('announce');
      sendConnectAttempt();
      return;
    }

    if (typeof data.nonce !== 'string' || data.nonce !== current.nonce) return;

    if (data.type === 'bridge.ready') {
      clearRetry();
      current.ready = true;
      if (typeof data.title === 'string') current.pageTitle = data.title;
      if (typeof data.url === 'string') current.pageUrl = data.url;
      current.tools = resolveToolsForCapabilities(data.capabilities);
      current.synced = true;
      safeSendWS({
        type: 'tools_sync',
        open_ref: current.openRef,
        tools: current.tools,
      });
      emitState('ready');
      return;
    }

    if (!current.ready) return;

    if (data.type === 'bridge.result') {
      const callId = typeof data.call_id === 'string' ? data.call_id.trim() : '';
      if (!callId) return;
      const pending = state.pendingCalls.get(callId);
      if (!pending) return;
      state.pendingCalls.delete(callId);
      const wasVisual = state.visualActiveCallIds.delete(callId);
      const reply = buildToolResultPayload({
        openRef: current.openRef,
        bridgeId: pending.bridgeId,
        callId,
        data,
      });
      safeSendWS(reply);
      emitState(wasVisual ? 'call_finished' : 'call_finished_silent');
      return;
    }

    if (data.type === 'bridge.state_changed') {
      if (data.event === 'user_takeover') {
        state.visualActiveCallIds.clear();
        emitState('user_takeover');
        if (typeof onTakeover === 'function') {
          try {
            onTakeover({ source: 'iframe', reason: 'user_takeover' });
          } catch {
            // Ignore callback errors.
          }
        }
        return;
      }
      if (data.event === 'navigation') {
        if (typeof data.title === 'string') current.pageTitle = data.title;
        if (typeof data.url === 'string') current.pageUrl = data.url;
        emitState('navigation');
      }
    }
  }

  function matchesServerMessage(msg) {
    if (state.disposed || !isPlainObject(msg) || msg.type !== 'tool_call') return false;
    const current = state.session;
    if (!current) return false;
    if (msg.app_id && msg.app_id !== current.appId) return false;
    if (msg.topic_id && msg.topic_id !== current.topicId) return false;
    return true;
  }

  function handleServerMessage(msg) {
    if (state.disposed || !isPlainObject(msg)) return;
    if (msg.type !== 'tool_call') return;
    const bridgeId = typeof msg.bridge_id === 'string' ? msg.bridge_id.trim() : '';
    const callId = typeof msg.call_id === 'string' ? msg.call_id.trim() : '';
    const name = typeof msg.name === 'string' ? msg.name.trim() : '';
    if (!bridgeId || !callId || !name) return;

    const current = state.session;
    if (!current || !current.ready
      || (msg.app_id && msg.app_id !== current.appId)
      || (msg.topic_id && msg.topic_id !== current.topicId)) {
      safeSendWS(buildErrorToolResult({
        bridgeId,
        callId,
        code: 'page_not_open',
        message: 'Artifact page is not ready or no longer open',
      }));
      return;
    }

    state.pendingCalls.set(callId, { bridgeId, method: name });
    state.visualActiveCallIds.add(callId);
    emitState('call_started');

    const posted = postToFrame(current.frame, current.appOrigin, {
      protocol: ARTIFACT_UI_BRIDGE_PROTOCOL,
      type: 'bridge.call',
      nonce: current.nonce,
      call_id: callId,
      method: name,
      params: isPlainObject(msg.arguments) ? msg.arguments : {},
    });
    if (!posted) {
      state.pendingCalls.delete(callId);
      state.visualActiveCallIds.delete(callId);
      emitState('call_failed');
      safeSendWS(buildErrorToolResult({
        openRef: current.openRef,
        bridgeId,
        callId,
        code: 'page_not_open',
        message: 'Failed to reach Artifact iframe',
      }));
    }
  }

  function handleWSOpen() {
    if (state.disposed) return;
    const current = state.session;
    if (!current || !current.ready) return;
    current.synced = true;
    safeSendWS({
      type: 'tools_sync',
      open_ref: current.openRef,
      tools: current.tools,
    });
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    subscribers.add(listener);
    return () => {
      subscribers.delete(listener);
    };
  }

  if (windowRef && typeof windowRef.addEventListener === 'function') {
    windowRef.addEventListener('message', handleWindowMessage);
  }

  function dispose() {
    if (state.disposed) return;
    deactivate('disposed');
    state.disposed = true;
    subscribers.clear();
    if (windowRef && typeof windowRef.removeEventListener === 'function') {
      windowRef.removeEventListener('message', handleWindowMessage);
    }
  }

  return {
    activate,
    deactivate,
    setMotionMode,
    takeover,
    handleWSOpen,
    matchesServerMessage,
    handleServerMessage,
    handleWindowMessage,
    subscribe,
    getState: getSnapshot,
    dispose,
    get active() { return Boolean(state.session); },
    get ready() { return Boolean(state.session?.ready); },
    get activeOpCount() { return state.visualActiveCallIds.size; },
    get motionMode() { return state.motionMode; },
  };
}
