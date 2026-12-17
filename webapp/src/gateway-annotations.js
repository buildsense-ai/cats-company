// Gateway application annotation bridge.
//
// Shared between the host page (CatsCo webapp) and the in-app annotation SDK
// script served from webapp/public/catsco-annotations.js. Gateway-only
// applications run cross-origin in an <iframe>; everything here is
// protocol-level: exact-origin + event.source validation on both sides, a
// per-binding session id, bounded schema normalization, and full dispose
// cleanup. No registry artifact identity, no task host dependency, and the
// SDK never posts chat messages by itself.

export const GATEWAY_ANNOTATIONS_CONTRACT = 'catsco.gateway-annotations.v1';
export const ARTIFACT_OPEN_BINDING_CONTRACT = 'catsco.artifact-open-binding.v1';

// Parent-only server capability. Never include this object in bridge messages.
// Expired certificates remain readable for draft recovery; callers explicitly
// check usability at capture and again at submit, rather than guessing a topic.
export function normalizeArtifactOpenBinding(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || value.contract_version !== ARTIFACT_OPEN_BINDING_CONTRACT
    || !/^aob_[A-Za-z0-9_-]{16,256}$/.test(value.open_ref || '')
    || typeof value.topic_id !== 'string' || !value.topic_id.trim()
    || value.topic_id.length > 256 || /[\u0000-\u001f\u007f]/.test(value.topic_id)
    || !Number.isSafeInteger(value.agent_uid) || value.agent_uid <= 0
    || !/^[a-z][a-z0-9_-]{0,47}$/.test(value.app_id || '')
    || typeof value.expires_at !== 'string' || !Number.isFinite(Date.parse(value.expires_at))) return null;
  try {
    const origin = new URL(value.app_origin);
    if (!['https:', 'http:'].includes(origin.protocol) || origin.origin !== value.app_origin) return null;
  } catch { return null; }
  return {
    contract_version: ARTIFACT_OPEN_BINDING_CONTRACT,
    open_ref: value.open_ref, topic_id: value.topic_id, agent_uid: value.agent_uid,
    app_id: value.app_id, app_origin: value.app_origin, expires_at: value.expires_at,
  };
}

export function artifactOpenBindingUsable(value, now = Date.now()) {
  const binding = normalizeArtifactOpenBinding(value);
  return Boolean(binding && Date.parse(binding.expires_at) > now);
}
export const GATEWAY_ANNOTATION_BRIDGE_CONTRACT = 'catsco.gateway-annotation-bridge.v1';

export const GATEWAY_HOST_CONNECT_TYPE = 'catsco.gateway.annotation.connect.v1';
export const GATEWAY_SDK_READY_TYPE = 'catsco.gateway.annotation.ready.v1';
export const GATEWAY_HOST_MODE_TYPE = 'catsco.gateway.annotation.mode.v1';
export const GATEWAY_SDK_TARGET_TYPE = 'catsco.gateway.annotation.target.v1';
export const GATEWAY_SDK_PAGE_TYPE = 'catsco.gateway.annotation.page.v1';
export const GATEWAY_SCREENSHOT_REQUEST_TYPE = 'catsco.gateway.annotation.screenshot.request.v1';
export const GATEWAY_SCREENSHOT_RESULT_TYPE = 'catsco.gateway.annotation.screenshot.result.v1';
export const GATEWAY_SCREENSHOT_CANCEL_TYPE = 'catsco.gateway.annotation.screenshot.cancel.v1';

// Artifact -> conversation compose channel.
export const ARTIFACT_COMPOSE_TYPE = 'catsco.artifact.compose.v1';
export const ARTIFACT_COMPOSE_ACK_TYPE = 'catsco.artifact.compose.ack.v1';
export const ARTIFACT_COMPOSE_CONTRACT = GATEWAY_ANNOTATION_BRIDGE_CONTRACT;

// Agent -> application point-back channel: the owning agent names a target
// on the app's page and the SDK highlights it so the user can see what the
// agent is referring to. The reply rides the ordinary message metadata; the
// frame only ever renders it.
export const GATEWAY_ANNOTATION_REPLY_CONTRACT = 'catsco.gateway-annotation-reply.v1';
export const GATEWAY_HOST_REPLY_TYPE = 'catsco.gateway.annotation.reply.v1';
export const GATEWAY_SDK_REPLY_ACK_TYPE = 'catsco.gateway.annotation.reply-ack.v1';

// Shape gate for an agent point-back attached to message metadata. Only the
// exact contract shape survives; anything else is treated as no reply.
// target.element_id / target.selector locate an element (at least one
// required unless a region rect is given); target.rect is viewport-normalized
// evidence used when the element anchors do not resolve.
export function normalizeGatewayAnnotationReply(value) {
  if (!plainObject(value)) return null;
  const strictKeys = new Set(['contract_version', 'app_id', 'target', 'note']);
  for (const key of Object.keys(value)) {
    if (!strictKeys.has(key) || key === '__proto__' || key === 'constructor' || key === 'prototype') return null;
  }
  if (value.contract_version !== GATEWAY_ANNOTATION_REPLY_CONTRACT) return null;
  const appId = boundedString(value.app_id, 48);
  if (appId === null || !/^[a-z][a-z0-9_-]{0,47}$/.test(appId) || CONTROL_FORBIDDEN.test(appId)) return null;

  const rawTarget = value.target;
  if (!plainObject(rawTarget)) return null;
  const targetKeys = new Set(['element_id', 'selector', 'rect', 'coordinate_space']);
  for (const key of Object.keys(rawTarget)) {
    if (!targetKeys.has(key) || key === '__proto__' || key === 'constructor' || key === 'prototype') return null;
  }
  const target = {};
  if (rawTarget.element_id !== undefined && rawTarget.element_id !== null) {
    target.element_id = boundedString(rawTarget.element_id, MAX_ID_CHARS);
    if (target.element_id === null || CONTROL_FORBIDDEN.test(target.element_id)) return null;
  }
  if (rawTarget.selector !== undefined && rawTarget.selector !== null) {
    target.selector = boundedString(rawTarget.selector, MAX_SELECTOR_CHARS);
    if (target.selector === null || CONTROL_FORBIDDEN.test(target.selector)) return null;
  }
  if (rawTarget.rect !== undefined && rawTarget.rect !== null) {
    target.rect = normalizedRect(rawTarget.rect);
    if (target.rect === null) return null;
    // A region rect is only meaningful in the iframe viewport space.
    if (rawTarget.coordinate_space !== 'viewport') return null;
    target.coordinate_space = 'viewport';
  } else if (rawTarget.coordinate_space !== undefined && rawTarget.coordinate_space !== null) {
    return null;
  }
  if (typeof target.element_id !== 'string' && typeof target.selector !== 'string' && !target.rect) return null;

  const reply = { contract_version: GATEWAY_ANNOTATION_REPLY_CONTRACT, app_id: appId, target };
  if (value.note !== undefined && value.note !== null) {
    const note = boundedString(value.note, MAX_LABEL_CHARS);
    if (note === null || FREE_TEXT_FORBIDDEN.test(note)) return null;
    if (note) reply.note = note;
  }
  return reply;
}

const SCREENSHOT_WARNINGS = ['cross-origin-image', 'unloaded-image', 'video', 'embedded-content', 'webgl-canvas', 'unreadable-canvas', 'cross-origin-background', 'sensitive-content-masked'];

function jpegDimensions(raw) {
  let offset = 2;
  while (offset + 4 <= raw.length) {
    if (raw.charCodeAt(offset++) !== 255) return null;
    while (raw.charCodeAt(offset) === 255) offset++;
    const marker = raw.charCodeAt(offset++);
    if (marker === 217 || marker === 218) return null;
    const size = raw.charCodeAt(offset) * 256 + raw.charCodeAt(offset + 1);
    if (size < 2 || offset + size > raw.length) return null;
    if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker)) {
      if (size < 8) return null;
      return { height: raw.charCodeAt(offset + 3) * 256 + raw.charCodeAt(offset + 4),
        width: raw.charCodeAt(offset + 5) * 256 + raw.charCodeAt(offset + 6) };
    }
    offset += size;
  }
  return null;
}

// Bound each input BEFORE decoding: untrusted frame binary is never canonical
// annotation JSON. JPEG marker + geometry checked again by UI image decoding.
export function normalizeGatewayScreenshotResult(value) {
  if (!plainObject(value) || !Array.isArray(value.screenshots) || value.screenshots.length !== 2
    || !Array.isArray(value.warnings) || value.warnings.length > 16
    || value.warnings.some((item) => !SCREENSHOT_WARNINGS.includes(item))) return null;
  const images = [];
  let total = 0;
  for (let index = 0; index < 2; index++) {
    const image = value.screenshots[index];
    if (!plainObject(image) || image.role !== (index === 0 ? 'full' : 'crop') || image.mime_type !== 'image/jpeg'
      || !Number.isInteger(image.width) || !Number.isInteger(image.height) || image.width < 1 || image.height < 1
      || image.width > 2048 || image.height > 2048 || typeof image.data_url !== 'string'
      || image.data_url.length > 23 + 4 * Math.ceil(2 * 1024 * 1024 / 3)) return null;
    const encoded = image.data_url.slice(23);
    if (!image.data_url.startsWith('data:image/jpeg;base64,') || !encoded.length || encoded.length % 4 !== 0
      || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null;
    const bytes = encoded.length * 3 / 4 - (encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0);
    if (bytes > 2 * 1024 * 1024) return null;
    let raw;
    try { raw = atob(encoded); } catch { return null; }
    if (raw.length !== bytes || bytes < 4 || raw.charCodeAt(0) !== 255 || raw.charCodeAt(1) !== 216
      || raw.charCodeAt(bytes - 2) !== 255 || raw.charCodeAt(bytes - 1) !== 217) return null;
    const geometry = jpegDimensions(raw);
    if (!geometry || geometry.width !== image.width || geometry.height !== image.height) return null;
    total += bytes;
    images.push({ role: image.role, mime_type: image.mime_type, data_url: image.data_url, width: image.width, height: image.height });
  }
  if (total > 4 * 1024 * 1024 || images[1].width > images[0].width || images[1].height > images[0].height) return null;
  return { screenshots: images, warnings: Array.from(new Set(value.warnings)) };
}

const SUPPORTED_KINDS = ['element', 'text', 'region'];
const SUPPORTED_MODES = ['off', 'select', 'element', 'text', 'region'];
const SUPPORTED_CAPABILITIES = ['element', 'text', 'region'];

// Gateway application ids use the same naming rule as server/artifact_launch.go.
const APP_ID_PATTERN = /^[a-z][a-z0-9_-]{0,47}$/;

const MAX_ANNOTATIONS = 20;
const MAX_TOTAL_BYTES = 16 * 1024;
const MAX_BODY_CHARS = 2000;
const MAX_LABEL_CHARS = 256;
const MAX_TEXT_CHARS = 2000;
const MAX_AFFIX_CHARS = 256;
const MAX_ID_CHARS = 128;
const MAX_SELECTOR_CHARS = 512;
const MAX_PATH_CHARS = 1024;
const MAX_REVISION_CHARS = 128;
const MAX_AGENT_UID = 2 ** 53;
const MAX_VIEWPORT_VALUE = 2 ** 20;
const UNIT_EPSILON = 1e-6;

// Identifiers (ids, selectors, paths, revisions) reject every control
// character; free-form text (text/prefix/suffix/body) may carry line breaks
// and tabs — matching the server's freetext rule (\n, \r, \t allowed).
const CONTROL_FORBIDDEN = /[\u0000-\u001f\u007f]/;
const FREE_TEXT_FORBIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

function plainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function boundedString(value, maxLength, allowEmpty = false) {
  if (typeof value !== 'string') return null;
  if (value.length > maxLength) return null;
  if (!allowEmpty && value.length === 0) return null;
  return value;
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function nonNegativeNumber(value, max) {
  const n = finiteNumber(value);
  return n !== null && n >= 0 && n <= max ? n : null;
}

function normalizedRect(value) {
  if (!plainObject(value)) return null;
  const x = finiteNumber(value.x);
  const y = finiteNumber(value.y);
  const width = finiteNumber(value.width);
  const height = finiteNumber(value.height);
  if (x === null || y === null || width === null || height === null) return null;
  // Viewport-normalized 0..1 (small float drift allowed, matching the
  // server's unit epsilon); zero-area rects carry no layout evidence.
  if (x < 0 || y < 0 || width <= 0 || height <= 0) return null;
  if (x + width > 1 + UNIT_EPSILON || y + height > 1 + UNIT_EPSILON) return null;
  return { x, y, width, height };
}

function normalizedViewport(value) {
  if (!plainObject(value)) return null;
  const width = nonNegativeNumber(value.width, MAX_VIEWPORT_VALUE);
  const height = nonNegativeNumber(value.height, MAX_VIEWPORT_VALUE);
  if (width === null || width === 0 || height === null || height === 0) return null;
  // scroll evidence is optional and defaults to 0, matching the server.
  const scrollX = value.scroll_x === undefined || value.scroll_x === null
    ? 0 : nonNegativeNumber(value.scroll_x, MAX_VIEWPORT_VALUE);
  const scrollY = value.scroll_y === undefined || value.scroll_y === null
    ? 0 : nonNegativeNumber(value.scroll_y, MAX_VIEWPORT_VALUE);
  if (scrollX === null || scrollY === null) return null;
  return { width, height, scroll_x: scrollX, scroll_y: scrollY };
}

function normalizedTarget(kind, value) {
  if (!plainObject(value)) return null;
  const target = {};
  const strictKeys = new Set(['element_id', 'selector', 'text', 'prefix', 'suffix', 'nearby_text', 'rect', 'coordinate_space', 'viewport']);
  for (const key of Object.keys(value)) {
    if (!strictKeys.has(key) || key === '__proto__' || key === 'constructor' || key === 'prototype') return null;
  }

  if (value.element_id !== undefined && value.element_id !== null) {
    target.element_id = boundedString(value.element_id, MAX_ID_CHARS);
    if (target.element_id === null || CONTROL_FORBIDDEN.test(target.element_id)) return null;
  }
  if (value.selector !== undefined && value.selector !== null) {
    target.selector = boundedString(value.selector, MAX_SELECTOR_CHARS);
    if (target.selector === null || CONTROL_FORBIDDEN.test(target.selector)) return null;
  }
  if (value.text !== undefined && value.text !== null) {
    target.text = boundedString(value.text, MAX_TEXT_CHARS, true);
    if (target.text === null || FREE_TEXT_FORBIDDEN.test(target.text)) return null;
  }
  if (value.prefix !== undefined && value.prefix !== null) {
    target.prefix = boundedString(value.prefix, MAX_AFFIX_CHARS, true);
    if (target.prefix === null || FREE_TEXT_FORBIDDEN.test(target.prefix)) return null;
  }
  if (value.suffix !== undefined && value.suffix !== null) {
    target.suffix = boundedString(value.suffix, MAX_AFFIX_CHARS, true);
    if (target.suffix === null || FREE_TEXT_FORBIDDEN.test(target.suffix)) return null;
  }
  // nearby_text is capture-side readable context around an element target
  // (own text plus sibling quotes), bounded like the text affixes.
  if (value.nearby_text !== undefined && value.nearby_text !== null) {
    target.nearby_text = boundedString(value.nearby_text, MAX_AFFIX_CHARS, true);
    if (target.nearby_text === null || FREE_TEXT_FORBIDDEN.test(target.nearby_text)) return null;
  }
  if (value.rect !== undefined && value.rect !== null) {
    target.rect = normalizedRect(value.rect);
    if (target.rect === null) return null;
  }
  if (value.coordinate_space !== undefined && value.coordinate_space !== null) {
    // The bridge only knows the iframe viewport; anything else is rejected.
    if (value.coordinate_space !== 'viewport') return null;
    target.coordinate_space = 'viewport';
  }
  if (value.viewport !== undefined && value.viewport !== null) {
    target.viewport = normalizedViewport(value.viewport);
    if (target.viewport === null) return null;
  }

  if (kind === 'element') {
    if (typeof target.element_id !== 'string' && typeof target.selector !== 'string') return null;
  } else if (kind === 'text') {
    if (typeof target.text !== 'string' || !/\S/.test(target.text)) return null;
  } else if (kind === 'region') {
    if (!plainObject(target.rect)) return null;
    if (target.coordinate_space !== 'viewport') return null;
    if (!plainObject(target.viewport)) return null;
  }
  return target;
}

function normalizedPage(value) {
  if (!plainObject(value)) return null;
  const page = {};
  const strictKeys = new Set(['path', 'revision']);
  for (const key of Object.keys(value)) {
    if (!strictKeys.has(key) || key === '__proto__' || key === 'constructor' || key === 'prototype') return null;
  }
  const path = value.path;
  if (typeof path !== 'string' || !path.startsWith('/') || path.length > MAX_PATH_CHARS) return null;
  if (CONTROL_FORBIDDEN.test(path) || path.includes('?') || path.includes('#')) return null;
  page.path = path;
  if (value.revision !== undefined && value.revision !== null) {
    if (typeof value.revision !== 'string' || value.revision.length === 0 || value.revision.length > MAX_REVISION_CHARS) return null;
    page.revision = value.revision;
  }
  return page;
}

function utf8Length(value) {
  return new TextEncoder().encode(value).length;
}

export function normalizeGatewayAnnotationSelection(value) {
  if (!plainObject(value)) return null;
  for (const key of Object.keys(value)) {
    if (!['id', 'kind', 'label', 'target'].includes(key)) return null;
  }
  const id = boundedString(value.id, MAX_ID_CHARS);
  if (id === null || CONTROL_FORBIDDEN.test(id)) return null;
  if (!SUPPORTED_KINDS.includes(value.kind)) return null;
  const kind = value.kind;
  const label = value.label === undefined || value.label === null ? '' : value.label;
  if (typeof label !== 'string' || label.length > MAX_LABEL_CHARS) return null;
  const target = normalizedTarget(kind, value.target);
  if (target === null) return null;
  return { id, kind, label, target };
}

// Document-level annotations carry the user's comment body; the server
// requires a non-blank body on every persisted annotation.
function normalizeGatewayAnnotationDocumentEntry(value) {
  if (!plainObject(value)) return null;
  for (const key of Object.keys(value)) {
    if (!['id', 'kind', 'label', 'body', 'target'].includes(key)) return null;
  }
  const body = boundedString(value.body, MAX_BODY_CHARS, true);
  if (body === null || !/\S/.test(body) || FREE_TEXT_FORBIDDEN.test(body)) return null;
  const selection = normalizeGatewayAnnotationSelection({
    id: value.id, kind: value.kind, label: value.label ?? '', target: value.target,
  });
  if (selection === null) return null;
  return { ...selection, body };
}

export function normalizeGatewayAnnotations(value) {
  if (!plainObject(value)) return null;
  for (const key of Object.keys(value)) {
    if (!['contract_version', 'agent_uid', 'app_id', 'page', 'annotations'].includes(key)) return null;
  }
  if (value.contract_version !== GATEWAY_ANNOTATIONS_CONTRACT) return null;
  const agentUid = finiteNumber(value.agent_uid);
  if (agentUid === null || agentUid < 1 || !Number.isInteger(agentUid) || agentUid > MAX_AGENT_UID) return null;
  const appId = boundedString(value.app_id, 48);
  if (appId === null || !APP_ID_PATTERN.test(appId)) return null;
  const page = normalizedPage(value.page);
  if (page === null) return null;
  if (!Array.isArray(value.annotations) || value.annotations.length > MAX_ANNOTATIONS) return null;
  const seenIds = new Set();
  const annotations = value.annotations.map((entry) => {
    const normalizedEntry = normalizeGatewayAnnotationDocumentEntry(entry);
    if (normalizedEntry === null || seenIds.has(normalizedEntry.id)) return null;
    seenIds.add(normalizedEntry.id);
    return normalizedEntry;
  });
  if (annotations.some((entry) => entry === null)) return null;
  const normalized = {
    contract_version: GATEWAY_ANNOTATIONS_CONTRACT,
    agent_uid: agentUid,
    app_id: appId,
    page,
    annotations: annotations.map(({ id, kind, label, body, target }) => ({ id, kind, label, body, target })),
  };
  let totalBytes;
  try {
    totalBytes = utf8Length(JSON.stringify(normalized));
  } catch {
    return null;
  }
  if (totalBytes > MAX_TOTAL_BYTES) return null;
  return normalized;
}

function bindingOrigin(binding) {
  try {
    return new URL(binding?.url || '', window.location.href).origin;
  } catch {
    return '';
  }
}

function inboundOrigin(event) {
  return event?.origin === 'null' ? '' : String(event?.origin || '');
}

function postToFrame(binding, message) {
  const contentWindow = binding?.frame?.contentWindow;
  const targetOrigin = bindingOrigin(binding);
  if (!contentWindow?.postMessage || !targetOrigin || targetOrigin === 'null') return false;
  try {
    contentWindow.postMessage(message, targetOrigin);
    return true;
  } catch {
    return false;
  }
}

function bindingKey(binding) {
  return `${binding?.agentUid ?? ''}|${binding?.appId ?? ''}|${binding?.openBinding?.open_ref ?? ''}|${bindingOrigin(binding)}`;
}

// Session identity -------------------------------------------------------
//
// Session tokens are opaque, monotonic per host instance, and only minted by
// this module. Frames cannot mint or guess them across hosts without seeing
// the exact token over a validated channel first, so stale frame replay from
// an old document or a foreign session collapses into 'stale-session' and is
// ignored.

function createSessionToken() {
  const cryptoInstance = typeof globalThis.crypto?.randomUUID === 'function' ? globalThis.crypto : null;
  if (cryptoInstance) {
    return `catsco_${cryptoInstance.randomUUID()}`;
  }
  return `catsco_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
}

// Minimal shape gate for the compose channel. The only content rule is
// "a non-empty string": this channel injects visible text into the owner's own
// conversation, so there is nothing here worth refusing beyond emptiness.
export function normalizeArtifactCompose(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (typeof value.text !== 'string') return null;
  if (!value.text.trim()) return null;
  return { text: value.text };
}

export function createGatewayAnnotationHost({
  getBinding,
  onReady,
  onSelection,
  onPageChange,
  onUnavailable,
  onModeChange,
  onReplyAck,
  onCompose,
} = {}) {
  if (typeof getBinding !== 'function') {
    throw new Error('getBinding is required');
  }
  const state = {
    disposed: false,
    session: null, // { token, binding, bindingKey, appId, agentUid, mode, frame, page }
    readyNotified: false,
    ready: null,
    page: null,
    signal: null,
    onAbort: null,
    selection: null,
    screenshot: null,
    screenshotSupported: false,
  };

  function watchSignal(binding) {
    const signal = binding?.signal;
    if (!state.onAbort) {
      state.onAbort = () => revoke('binding-gone');
    }
    if (signal && typeof signal.addEventListener === 'function' && !state.signal) {
      state.signal = signal;
      signal.addEventListener('abort', state.onAbort, { once: true });
    }
  }

  function unwatchSignal() {
    if (state.signal && state.onAbort && typeof state.signal.removeEventListener === 'function') {
      state.signal.removeEventListener('abort', state.onAbort);
    }
    state.signal = null;
  }

  function notify(callback, ...args) {
    if (state.disposed || typeof callback !== 'function') return;
    try {
      callback(...args);
    } catch {
      // Host callbacks run inside DOM event dispatch; a throwing consumer
      // must not break the dispatcher or other windows' message handlers.
    }
  }

  function revoke(reason = 'rebind', { silent = false } = {}) {
    cancelScreenshot('stale-document');
    state.selection = null;
    state.screenshotSupported = false;
    const previous = state.session;
    state.session = null;
    state.readyNotified = false;
    state.ready = null;
    state.page = null;
    unwatchSignal();
    if (previous && !silent) {
      notify(onUnavailable, previous.binding, reason);
    }
    return previous ?? null;
  }

  function hostConnectMessage() {
    return {
      type: GATEWAY_HOST_CONNECT_TYPE,
      contract_version: GATEWAY_ANNOTATION_BRIDGE_CONTRACT,
      session_id: state.session.token,
      request_id: state.session.requestId,
    };
  }

  function validSession(event) {
    const current = state.session;
    if (!current) return 'no-session';
    if (event.source !== current.frame?.contentWindow) return 'wrong-frame';
    if (!bindingOrigin(current.binding) || bindingOrigin(current.binding) !== inboundOrigin(event)) {
      return 'bad-origin';
    }
    const payload = event.data;
    if (!plainObject(payload)) return 'bad-payload';
    if (payload.contract_version !== GATEWAY_ANNOTATION_BRIDGE_CONTRACT) return 'wrong-contract';
    if (payload.session_id !== current.token) return 'stale-session';
    return null;
  }

  function defaultPage() {
    return { path: '/', revision: undefined };
  }

  function mergedPage(incoming, preferIncoming = true) {
    const base = preferIncoming ? (state.page ?? defaultPage()) : defaultPage();
    if (!incoming) return base;
    const next = { ...base };
    if (typeof incoming.path === 'string') next.path = incoming.path;
    if (incoming.revision === undefined || incoming.revision === null) delete next.revision;
    else next.revision = incoming.revision;
    return next;
  }

  function handleReady(event, payload) {
    // A ready only completes the handshake it answers: the request_id is
    // minted per connect and echoed by the SDK, so a late ready from an
    // older connect (or a replayed one) cannot activate the new session.
    if (payload.request_id !== state.session.requestId) return;
    // A duplicate ready for the already-completed handshake must be ignored
    // BEFORE any state mutation: replaying it would roll back page/capability
    // state the frame has since superseded (page.v1) without notifying the
    // UI. A new explicit connect replaces the token and re-opens the gate.
    if (state.readyNotified) return;
    const capabilities = payload.capabilities;
    if (!Array.isArray(capabilities) || capabilities.length === 0
      || capabilities.some((item) => !SUPPORTED_CAPABILITIES.includes(item))) {
      notify(onUnavailable, state.session.binding, 'bad-capabilities');
      revoke('bad-capabilities', { silent: true });
      return;
    }
    const reportedPage = normalizedPage(payload.page) ?? defaultPage();
    state.page = reportedPage;
    state.screenshotSupported = payload.screenshot_supported === true;
    state.ready = { capabilities: capabilities.slice(), page: reportedPage };
    state.readyNotified = true;
    notify(onReady, state.ready);
    setModeInternal();
  }

  function setModeInternal() {
    if (!state.session) return false;
    postToFrame(state.session.binding, {
      type: GATEWAY_HOST_MODE_TYPE,
      contract_version: GATEWAY_ANNOTATION_BRIDGE_CONTRACT,
      session_id: state.session.token,
      mode: state.session.mode,
    });
    return true;
  }

  function handlePage(event, payload) {
    // Page/target reports are only meaningful on a completed handshake.
    if (!state.ready) return;
    const page = normalizedPage(payload.page);
    if (page === null) {
      notify(onUnavailable, state.session.binding, 'bad-page');
      return;
    }
    // A page report is a full snapshot of the frame's current document:
    // replace, never merge — a dropped revision must actually drop.
    cancelScreenshot('stale-document');
    state.selection = null;
    state.page = page;
    notify(onPageChange, state.page);
  }

  function handleTarget(event, payload) {
    // A target is only accepted after ready, in the currently active
    // explicit mode, for a kind the SDK declared, on the page the host
    // currently tracks. Anything else is stale or mixed-document state.
    if (!state.ready) return;
    const mode = state.session.mode;
    if (mode === 'off') return;
    // Out-of-mode messages are silent noise (a buggy or racing SDK), not
    // reportable protocol violations; kind is checked on the raw payload
    // before deeper schema validation.
    if (mode === 'select' ? !SUPPORTED_KINDS.includes(payload?.selection?.kind) : payload?.selection?.kind !== mode) return;
    const selection = normalizeGatewayAnnotationSelection(payload.selection);
    if (selection === null) {
      notify(onUnavailable, state.session.binding, 'bad-selection');
      return;
    }
    if (mode === 'select' && (!selection.target.rect || selection.target.coordinate_space !== 'viewport' || !selection.target.viewport)) {
      notify(onUnavailable, state.session.binding, 'bad-selection');
      return;
    }
    if (mode === 'select' && selection.kind === 'element'
      && selection.target.rect.width * selection.target.rect.height >= 0.65) {
      setModeInternal(); // Clear the selection outline in older runtimes.
      return;
    }
    if (!state.ready.capabilities.includes(selection.kind)) {
      notify(onUnavailable, state.session.binding, 'capability-mismatch');
      return;
    }
    const page = normalizedPage(payload.page);
    if (page === null) {
      notify(onUnavailable, state.session.binding, 'bad-page');
      return;
    }
    if (page.path !== state.page.path || (page.revision || '') !== (state.page.revision || '')) {
      // The frame is speaking for a document the host has not accepted as
      // current (missing page.v1 or out-of-order messages): the target must
      // not be silently re-anchored onto a page it does not belong to.
      notify(onUnavailable, state.session.binding, 'page-drift');
      return;
    }
    cancelScreenshot('selection-changed');
    state.selection = { id: selection.id, page: { ...state.page }, target: selection.target };
    notify(onSelection, selection, state.page);
  }

  function screenshotError(code) {
    const error = new Error(code);
    error.code = code;
    return error;
  }

  function clearScreenshot(pending) {
    state.screenshot = null;
    clearTimeout(pending.timer);
    clearTimeout(pending.retryTimer);
    pending.signal?.removeEventListener('abort', pending.onAbort);
  }

  function cancelScreenshot(reason = 'canceled') {
    const pending = state.screenshot;
    if (!pending) return false;
    clearScreenshot(pending);
    if (pending.request && pending.session === state.session?.token) postToFrame(state.session.binding, {
      type: GATEWAY_SCREENSHOT_CANCEL_TYPE, contract_version: GATEWAY_ANNOTATION_BRIDGE_CONTRACT,
      session_id: pending.session, request_id: pending.request,
    });
    pending.reject(screenshotError(reason));
    return true;
  }

  function failScreenshot(pending, reason) {
    if (state.screenshot !== pending) return;
    clearScreenshot(pending);
    pending.reject(screenshotError(reason));
  }

  function postScreenshotRequest(pending) {
    if (state.screenshot !== pending || !revalidateBinding()) return;
    pending.request = createSessionToken();
    if (!postToFrame(state.session.binding, { type: GATEWAY_SCREENSHOT_REQUEST_TYPE,
      contract_version: GATEWAY_ANNOTATION_BRIDGE_CONTRACT, session_id: pending.session,
      request_id: pending.request, selection_id: pending.selection.id, page: pending.page })) cancelScreenshot('screenshot-unavailable');
  }

  function captureScreenshot({ selectionId, page, signal } = {}) {
    if (state.disposed || !revalidateBinding() || !state.session || !state.ready) return Promise.reject(screenshotError('stale-document'));
    if (!state.screenshotSupported) return Promise.reject(screenshotError('screenshot-unavailable'));
    const targetPage = normalizedPage(page);
    const selected = state.selection;
    if (!selected || selectionId !== selected.id || !targetPage || targetPage.path !== state.page.path
      || (targetPage.revision || '') !== (state.page.revision || '') || !selected.target.rect
      || selected.target.coordinate_space !== 'viewport' || !selected.target.viewport) return Promise.reject(screenshotError('stale-selection'));
    if (signal?.aborted) return Promise.reject(screenshotError('canceled'));
    cancelScreenshot('superseded');
    return new Promise((resolve, reject) => {
      const pending = { request: null, session: state.session.token, selection: selected,
        page: { ...targetPage }, resolve, reject, signal, timer: null, onAbort: null, retryTimer: null, retryDelay: 150 };
      state.screenshot = pending;
      pending.onAbort = () => cancelScreenshot('canceled');
      signal?.addEventListener('abort', pending.onAbort, { once: true });
      pending.timer = setTimeout(() => cancelScreenshot('capture-timeout'), 20000);
      postScreenshotRequest(pending);
    });
  }

  function handleScreenshot(payload) {
    const pending = state.screenshot;
    if (!pending?.request || payload.request_id !== pending.request || payload.selection_id !== pending.selection.id) return;
    const page = normalizedPage(payload.page);
    if (!page || page.path !== pending.page.path || (page.revision || '') !== (pending.page.revision || '')
      || state.selection !== pending.selection) { failScreenshot(pending, 'stale-document'); return; }
    if (payload.error) {
      if (plainObject(payload.error) && payload.error.code === 'capture-busy') {
        // Canceling a selection cannot interrupt the frame's renderer. Retire
        // this request ID now, and keep the original timeout and abort signal.
        pending.request = null;
        pending.retryTimer = setTimeout(() => postScreenshotRequest(pending), pending.retryDelay);
        pending.retryDelay = Math.min(pending.retryDelay * 2, 1000);
        return;
      }
      const allowed = ['canceled', 'superseded', 'selection-changed', 'stale-document', 'bad-geometry', 'page-too-large',
        'renderer-unavailable', 'unsupported-style', 'capture-failed', 'image-too-large', 'encode-failed', 'canvas-unavailable'];
      const code = plainObject(payload.error) && allowed.includes(payload.error.code) ? payload.error.code : 'capture-failed';
      failScreenshot(pending, code);
      return;
    }
    const normalized = normalizeGatewayScreenshotResult(payload);
    const viewport = pending.selection.target.viewport;
    const scale = normalized ? normalized.screenshots[0].width / viewport.width : 0;
    if (!normalized || scale <= 0 || scale > 2 || Math.abs(normalized.screenshots[0].height - viewport.height * scale) > 2) {
      failScreenshot(pending, 'bad-screenshot'); return;
    }
    const full = normalized.screenshots[0], crop = normalized.screenshots[1], rect = pending.selection.target.rect;
    const left = Math.max(0, Math.floor(rect.x * full.width - 16 * full.width / viewport.width));
    const top = Math.max(0, Math.floor(rect.y * full.height - 16 * full.height / viewport.height));
    // Mirror the SDK exactly: multiply each axis by the bitmap dimension first,
    // then sum. Summing the rect first can differ by one pixel on floats.
    const right = Math.min(full.width, Math.ceil(rect.x * full.width + rect.width * full.width + 16 * full.width / viewport.width));
    const bottom = Math.min(full.height, Math.ceil(rect.y * full.height + rect.height * full.height + 16 * full.height / viewport.height));
    if (crop.width !== Math.max(1, right - left) || crop.height !== Math.max(1, bottom - top)) {
      failScreenshot(pending, 'bad-screenshot'); return;
    }
    clearScreenshot(pending);
    pending.resolve({ request_id: pending.request, session_id: pending.session, selection_id: pending.selection.id,
      page: pending.page, ...normalized });
  }

  function handleModeExit(payload) {
    // Only the SDK's explicit Escape exit may change host mode. It must
    // belong to the ready document/session, never to an old page or frame.
    if (!state.ready || state.session.mode !== 'select' || payload.mode !== 'off') return;
    const page = normalizedPage(payload.page);
    if (!page || page.path !== state.page.path || (page.revision || '') !== (state.page.revision || '')) return;
    setMode('off');
    notify(onModeChange, 'off');
  }

  // The compose channel. `onCompose(text, binding)` is the consumer's
  // injection point: it decides which conversation this belongs to and sends.
  // It may return a promise; the ack is withheld until it settles.
  function handleCompose(payload) {
    if (!state.ready) {
      ackCompose(payload, false, 'not_connected');
      return;
    }
    const normalized = normalizeArtifactCompose(payload);
    if (!normalized) {
      ackCompose(payload, false, 'empty_text');
      return;
    }
    let outcome;
    try {
      outcome = typeof onCompose === 'function'
        ? onCompose(normalized.text, state.session?.binding)
        : null;
    } catch {
      outcome = { ok: false, reason: 'send_failed' };
    }
    Promise.resolve(outcome).then((result) => {
      const ok = Boolean(result && result.ok);
      ackCompose(payload, ok, ok ? '' : (result && result.reason) || 'send_failed');
    }).catch(() => {
      ackCompose(payload, false, 'send_failed');
    });
  }

  // Forward an agent point-back into the live frame. The reply is display
  // only: it never reaches app JS as input, it just drives the SDK overlay.
  // `fromUid` is the message author's uid — a point-back is only honoured
  // when it comes from the agent this binding belongs to; anyone else in
  // the conversation is ignored. `onReplyAck` reports whether the frame
  // could resolve the target.
  function reply(value, fromUid) {
    if (state.disposed || !revalidateBinding() || !state.session || !state.ready) return false;
    const sender = Number(fromUid);
    if (!Number.isSafeInteger(sender) || sender <= 0 || sender !== state.session.agentUid) return false;
    const normalized = normalizeGatewayAnnotationReply(value);
    if (!normalized) return false;
    if (normalized.app_id !== state.session.appId) return false;
    const requestId = createSessionToken();
    return postToFrame(state.session.binding, {
      type: GATEWAY_HOST_REPLY_TYPE,
      contract_version: GATEWAY_ANNOTATION_BRIDGE_CONTRACT,
      session_id: state.session.token,
      request_id: requestId,
      target: normalized.target,
      note: normalized.note,
    });
  }

  function handleReplyAck(payload) {
    if (!state.ready) return;
    const requestId = typeof payload.request_id === 'string' ? payload.request_id : '';
    const resolved = payload.resolved === true;
    const reason = typeof payload.reason === 'string' ? payload.reason.slice(0, 64) : '';
    notify(onReplyAck, { request_id: requestId, resolved, reason });
  }

  // The ack deliberately carries no conversation id: the application cannot act
  // on one (it has no platform API access from a cross-origin frame), so
  // success/failure is the whole contract.
  function ackCompose(payload, accepted, reason) {
    const binding = state.session?.binding;
    if (!binding) return;
    postToFrame(binding, {
      type: ARTIFACT_COMPOSE_ACK_TYPE,
      contract_version: GATEWAY_ANNOTATION_BRIDGE_CONTRACT,
      session_id: state.session.token,
      request_id: typeof payload.request_id === 'string' ? payload.request_id : '',
      accepted,
      reason,
    });
  }

  function handleWindowMessage(event) {
    if (state.disposed) return;
    const current = state.session;
    if (current?.frame) {
      // Re-check the live binding on every message: if the consumer's
      // binding has moved on or disappeared, messages from the stale frame
      // are refused even before session/origin checks.
      if (!revalidateBinding()) return;
      const failure = validSession(event);
      if (failure) return;
      const payload = event.data;
      switch (payload.type) {
        case GATEWAY_SDK_READY_TYPE:
          handleReady(event, payload);
          return;
        case GATEWAY_SDK_TARGET_TYPE:
          handleTarget(event, payload);
          return;
        case GATEWAY_SDK_PAGE_TYPE:
          handlePage(event, payload);
          return;
        case GATEWAY_SCREENSHOT_RESULT_TYPE:
          handleScreenshot(payload);
          return;
        case GATEWAY_HOST_MODE_TYPE:
          handleModeExit(payload);
          return;
        case ARTIFACT_COMPOSE_TYPE:
          handleCompose(payload);
          return;
        case GATEWAY_SDK_REPLY_ACK_TYPE:
          handleReplyAck(payload);
          return;
        default:
          return;
      }
    }
  }

  function revalidateBinding() {
    // The binding lives outside this module (messages/camera/tool state).
    // When it disappears or moves to a different frame/app, old session
    // state must be revoked immediately rather than routing messages to a
    // frame that is no longer the active binding.
    const current = state.session;
    if (!current) return true;
    const binding = getBinding();
    if (!binding) {
      revoke('binding-gone');
      return false;
    }
    if (bindingKey(binding) !== current.bindingKey || binding.frame?.contentWindow !== current.frame?.contentWindow) {
      revoke('binding-changed');
      return false;
    }
    current.binding = binding;
    return true;
  }

  function connect(bindingOverride = null) {
    if (state.disposed) return false;
    const nextBinding = bindingOverride ?? getBinding();
    if (!nextBinding?.frame?.contentWindow?.postMessage) return false;
    // Every explicit connect is a new-document handshake: it always mints a
    // fresh session token (and request_id) and posts a fresh connect. A
    // reloaded iframe must not inherit the previous document's token, and
    // any in-flight state from the old session is dead immediately.
    if (state.session) revoke('rebind');
    const token = createSessionToken();
    const requestId = createSessionToken();
    state.session = {
      token,
      requestId,
      binding: nextBinding,
      bindingKey: bindingKey(nextBinding),
      appId: nextBinding.appId ?? null,
      agentUid: nextBinding.agentUid ?? null,
      mode: 'off',
      frame: nextBinding.frame,
    };
    state.readyNotified = false;
    state.ready = null;
    state.page = null;
    watchSignal(nextBinding);
    return postToFrame(nextBinding, hostConnectMessage());
  }

  // Re-post the handshake that is already open, without minting anything new.
  //
  // The SDK listens for `connect` from its own document, so a message posted
  // before that document's listener exists is dropped with no error anywhere —
  // which is why a single attempt left the channel permanently closed. Posting
  // the SAME session/request pair again is safe: the SDK treats an unchanged
  // pair as the same handshake (no state reset) and answers `ready` again. A
  // second `connect()` would instead mint a new token and revoke the live
  // session, so retries must go through this function.
  function retransmit() {
    if (state.disposed || !state.session) return false;
    if (state.readyNotified) return true;
    if (!revalidateBinding()) return false;
    return postToFrame(state.session.binding, hostConnectMessage());
  }

  function setMode(mode) {
    if (state.disposed) return false;
    if (!SUPPORTED_MODES.includes(mode)) return false;
    const binding = getBinding();
    if (!binding) return false;
    if (!revalidateBinding()) return false;
    if (!state.session) {
      const connected = connect(binding);
      if (!connected) return false;
      revalidateBinding();
    }
    if (!state.session) return false;
    if (state.session.mode !== mode) {
      cancelScreenshot();
      state.selection = null;
      state.session.mode = mode;
    }
    return setModeInternal();
  }

  const host = {
    connect,
    retransmit,
    setMode,
    reply,
    handleWindowMessage,
    captureScreenshot,
    cancelScreenshot,
    screenshotSupported: () => state.screenshotSupported && !state.disposed,
    compose: (text) => handleCompose({ text, request_id: '' }),
    hasSession: () => state.session !== null && !state.disposed,
    readyCapabilities: () => (state.ready ? state.ready.capabilities.slice() : []),
    deactivate() {
      if (state.session) {
        revoke('deactivate');
        return true;
      }
      return false;
    },
    dispose() {
      state.disposed = true;
      revoke('dispose', { silent: true });
    },
  };
  Object.defineProperty(host, 'sessionToken', {
    get: () => (state.session ? state.session.token : null),
    enumerable: true,
  });
  Object.defineProperty(host, 'page', {
    get: () => (state.page ? { ...state.page } : null),
    enumerable: true,
  });
  return host;
}
