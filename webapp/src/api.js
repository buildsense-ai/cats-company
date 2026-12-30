import {
  API_BASE,
  authApi,
  getAuthRevision,
  getPushCleanupRegistrationIDs,
  getPushPromptOwner,
  getPushRegistrationID,
  getToken,
  isCurrentAuthSession,
  isTokenExpired,
  request,
  responseErrorMessage,
  setToken as setSessionToken,
} from './auth-session';
import { fetchWithRequestError } from './utils/request-error';
import { redeemRelayInvite } from './utils/plan-invite';
import { normalizeArtifactOpenBinding } from './gateway-annotations';

// Each browser tab owns its opens. Capture the original auth token solely for
// best-effort HTTP revocation after logout; never expose it (or open_ref) to apps.
const OPEN_BINDINGS_MAX = 64;
const TOPIC_LAST_SEQ_MAX = 100;

function pruneOpenBindings(map, revoke) {
  const now = Date.now();
  for (const [ref, owned] of map) {
    if (owned?.expiresAt && owned.expiresAt <= now) {
      map.delete(ref);
    }
  }
  while (map.size > OPEN_BINDINGS_MAX) {
    const oldestRef = map.keys().next().value;
    if (oldestRef === undefined) break;
    if (typeof revoke === 'function') {
      void revoke(oldestRef).catch(() => {});
    } else {
      map.delete(oldestRef);
    }
  }
}

const artifactOpenBindings = new Map();
function revokeArtifactOpenBinding(openRef) {
  const owned = artifactOpenBindings.get(openRef);
  artifactOpenBindings.delete(openRef);
  return request('DELETE', `/api/artifacts/open-bindings/${encodeURIComponent(openRef)}`,
    undefined, { timeoutMs: 3000, ...(owned ? { authToken: owned.token } : {}) });
}
function trackArtifactOpenBinding(openRef, expiresAt, token, revision) {
  if (!openRef) return;
  const parsedExpiresAt = Date.parse(expiresAt);
  artifactOpenBindings.set(openRef, {
    token,
    revision,
    ...(Number.isFinite(parsedExpiresAt) ? { expiresAt: parsedExpiresAt } : {}),
  });
  pruneOpenBindings(artifactOpenBindings, revokeArtifactOpenBinding);
  if (!isCurrentAuthSession(token, revision)) {
    void revokeArtifactOpenBinding(openRef).catch(() => {});
    throw new Error('登录状态已变化，请重新打开应用');
  }
}
const fileOpenBindings = new Map();
function revokeFileAnnotationBinding(openRef) {
  const owned = fileOpenBindings.get(openRef);
  fileOpenBindings.delete(openRef);
  return request('DELETE', `/api/files/open-bindings/${encodeURIComponent(openRef)}`,
    undefined, { timeoutMs: 3000, ...(owned ? { authToken: owned.token } : {}) });
}

window.addEventListener('cc:auth-changed', () => {
  topicLastSeq = {};
  for (const [ref, owned] of fileOpenBindings) {
    if (!isCurrentAuthSession(owned.token, owned.revision)) {
      void revokeFileAnnotationBinding(ref).catch(() => {});
    }
  }
  for (const [ref, owned] of artifactOpenBindings) {
    if (!isCurrentAuthSession(owned.token, owned.revision)) {
      void revokeArtifactOpenBinding(ref).catch(() => {});
    }
  }
});
window.addEventListener('pagehide', () => {
  for (const [ref, owned] of fileOpenBindings) {
    fileOpenBindings.delete(ref);
    void fetch(`${API_BASE}/api/files/open-bindings/${encodeURIComponent(ref)}`, {
      method: 'DELETE', keepalive: true,
      headers: { Authorization: `Bearer ${owned.token}` },
    }).catch(() => {});
  }
  for (const [ref, owned] of artifactOpenBindings) {
    artifactOpenBindings.delete(ref);
    void fetch(`${API_BASE}/api/artifacts/open-bindings/${encodeURIComponent(ref)}`, {
      method: 'DELETE', keepalive: true,
      headers: { Authorization: `Bearer ${owned.token}` },
    }).catch(() => {});
  }
});

export {
  getAuthRevision,
  getPushCleanupRegistrationIDs,
  getPushPromptOwner,
  getPushRegistrationID,
  getToken,
  isCurrentAuthSession,
  isTokenExpired,
} from './auth-session';

const LOCAL_XIAOBA_BASE = import.meta.env.VITE_XIAOBA_LOCAL_API || '/local-xiaoba';
const DEFAULT_WS_SCHEME = window.location.protocol === 'https:' ? 'wss' : 'ws';
const WS_URL = import.meta.env.VITE_WS_URL || `${DEFAULT_WS_SCHEME}://${window.location.host}/v0/channels`;

let wsConn = null;
let wsReconnectTimer = null;
let wsConnectTimer = null;
let wsStableTimer = null;
let wsGeneration = 0;
let wsReconnectAttempt = 0;
let msgHandlers = [];
let wsConnected = false;
let wsArtifactPreviewSession = null;
let topicLastSeq = {};
let wsActiveTopic = '';
let wsPushSubscriptionID = '';
let wsAuthToken = '';
let wsAuthQueryName = 'token';

const WS_RECONNECT_DELAYS = [1000, 2000, 4000, 8000, 15000, 30000];
const WS_CONNECT_TIMEOUT_MS = 10000;
const WS_STABLE_CONNECTION_MS = 10000;
const PUSH_UNSUBSCRIBE_TIMEOUT_MS = 3000;
const DIRECT_REQUEST_TIMEOUT_MS = 15_000;
const ARTIFACT_PREVIEW_SESSION_CONTRACT = 'catsco.artifact-preview-session.v1';
// Development's public compatibility catalogue uses a narrowly scoped proxy.
const DEV_ARTIFACT_GATEWAY_BASE = '/artifact-gateway';
// Asking the server for a one-time code is a short round trip; keep it bounded
// so a slow platform never blocks opening an application.
const ARTIFACT_LAUNCH_TIMEOUT_MS = 8_000;
// The gateway application list is read alongside the artifact registry and only
// adds cards to it, so it gets a shorter leash: the registry's own cards render as
// soon as the registry answers, and a gateway that stops answering should cost a
// missing card rather than a stalled conversation.
//
// The value is chosen from measurement, not from a chain of budgets. A cold list —
// the gateway's probe cache is 10s, and probing an unreachable application costs
// up to `PROBE_TIMEOUT_MS` 3s — measures ~3.03s, so 8s leaves roughly 2.6x
// headroom. Note the platform sits in front of the gateway with its own 10s
// upstream timeout (`artifactUpstreamTimeout` in server/cloud_artifacts.go), which
// is *longer* than this bound: a request taking 8-10s is abandoned here while the
// platform is still working. That is deliberate — 10s is too long to hold a card
// back — but it means this is not "greater than the server's budget" and the
// comment should not claim to be.
const ARTIFACT_GATEWAY_TIMEOUT_MS = 8_000;

function normalizeArtifactPreviewSession(value) {
  if (!value || typeof value !== 'object'
    || value.contract_version !== ARTIFACT_PREVIEW_SESSION_CONTRACT
    || typeof value.token !== 'string' || !value.token || value.token.length > 1024) return null;
  return {
    contract_version: ARTIFACT_PREVIEW_SESSION_CONTRACT,
    token: value.token,
  };
}

export function toWritableBotSkillRefs(skills) {
  if (!Array.isArray(skills)) return skills;
  return skills.map((skill) => ({
    source: skill?.source,
    skillId: skill?.skillId,
    version: skill?.version,
    contentHash: skill?.contentHash,
  }));
}

function currentPageVisibility() {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden'
    ? 'hidden'
    : 'visible';
}

function isBrowserOnline() {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

function normalizePageVisibility(value) {
  return value === 'visible' ? 'visible' : 'hidden';
}

let wsPageVisibility = currentPageVisibility();
let wsPageFocused = currentPageVisibility() === 'visible'
  && (typeof document?.hasFocus !== 'function' || document.hasFocus());

function currentPageFocused() {
  return currentPageVisibility() === 'visible'
    && (typeof document?.hasFocus !== 'function' || document.hasFocus());
}

function wsAttentionPayload() {
  return {
    visibility: wsPageVisibility,
    focused: wsPageFocused,
    active_topic: wsActiveTopic,
    push_subscription_id: wsPushSubscriptionID,
  };
}

export async function pushSubscriptionIDForEndpoint(endpoint) {
  const normalized = String(endpoint || '').trim();
  if (!normalized || !globalThis.crypto?.subtle) return '';
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(normalized),
  );
  let binary = '';
  for (const value of new Uint8Array(digest)) binary += String.fromCharCode(value);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function updateTopicSeq(topicId, seq) {
  if (!topicId) return;
  if (!topicLastSeq[topicId] || seq > topicLastSeq[topicId]) {
    delete topicLastSeq[topicId];
    topicLastSeq[topicId] = seq;
    const keys = Object.keys(topicLastSeq);
    if (keys.length > TOPIC_LAST_SEQ_MAX) {
      for (let i = 0; i < keys.length - TOPIC_LAST_SEQ_MAX; i += 1) {
        delete topicLastSeq[keys[i]];
      }
    }
  }
}

export function requestMissedMessages(topicId) {
  const lastSeq = topicLastSeq[topicId] || 0;
  if (lastSeq > 0) {
    sendWS({ get: { id: nextMsgId(), topic: topicId, what: 'history', seq: lastSeq } });
  }
}

export function setToken(nextToken) {
  wsArtifactPreviewSession = null;
  if (!nextToken) {
    wsPushSubscriptionID = '';
    wsActiveTopic = '';
    topicLastSeq = {};
  }
  setSessionToken(nextToken);
}

export function getWebSocketURL() {
  return WS_URL;
}

export function getApiBaseURL() {
  if (!API_BASE) return window.location.origin.replace(/\/+$/, '');
  try {
    return new URL(API_BASE, window.location.origin).toString().replace(/\/+$/, '');
  } catch {
    return window.location.origin.replace(/\/+$/, '');
  }
}

// 已知生产入口域名 → 媒体加速域。未知域名（测试/预览/本地）返回 ''，
// /uploads/ 保持相对路径解析到各自环境，避免误指生产 CDN。
const MEDIA_HOST_BASES = {
  'catsco.cc': 'https://i.catsco.cc',
  'www.catsco.cc': 'https://i.catsco.cc',
  'app.catsco.cc': 'https://i.catsco.cc',
  'catsco.cn': 'https://i.catsco.cn',
  'www.catsco.cn': 'https://i.catsco.cn',
  'app.catsco.cn': 'https://i.catsco.cn',
};

export function mediaBaseForHostname(hostname) {
  if (!hostname) return '';
  return MEDIA_HOST_BASES[String(hostname).toLowerCase()] || '';
}

// 媒体加速域（/uploads 图片与文件专用）：优先 VITE_MEDIA_BASE 显式配置；
// 生产环境仅对已知入口域名自动切换（见 MEDIA_HOST_BASES）；
// 开发环境默认关闭，图片继续按 API_BASE 相对解析（本地联调不受影响）。
const MEDIA_BASE = (() => {
  const explicit = String(import.meta.env.VITE_MEDIA_BASE || '').trim();
  if (explicit) {
    try {
      const parsed = new URL(explicit);
      // 媒体域必须是 https 域名根、不含凭据/查询/锚点（资源路径保持 /uploads/...）。
      if (
        parsed.protocol === 'https:'
        && (parsed.pathname === '' || parsed.pathname === '/')
        && !parsed.username && !parsed.password && !parsed.search && !parsed.hash
      ) {
        return parsed.origin;
      }
    } catch {
      // 非法配置按未配置处理，回退到按入口域名自动选择。
    }
  }
  if (import.meta.env.DEV || typeof window === 'undefined') return '';
  return mediaBaseForHostname(window.location.hostname);
})();

export function resolveMediaURL(url) {
  if (!url) return '';
  if (/^https?:\/\//i.test(url)) return url;
  if (MEDIA_BASE && String(url).startsWith('/uploads/')) return `${MEDIA_BASE}${url}`;
  return `${API_BASE}${url}`;
}

export function isWSConnected() {
  return wsConnected;
}

export function hasArtifactPreviewSession() {
  return Boolean(wsArtifactPreviewSession?.token);
}

async function localRequest(method, path, body, options = {}) {
  const { timeoutMs = 45_000 } = options;
  const controller = new AbortController();
  const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    let response;
    try {
      response = await fetch(`${LOCAL_XIAOBA_BASE}${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
    } catch (cause) {
      const error = new Error(
        cause?.name === 'AbortError'
          ? '本地 XiaoBa 请求超时，请确认 Dashboard 和 Connector 正常运行。'
          : '无法连接本地 XiaoBa，请确认 Dashboard 已启动。',
      );
      error.code = cause?.name === 'AbortError' ? 'LOCAL_REQUEST_TIMEOUT' : 'LOCAL_REQUEST_FAILED';
      error.cause = cause;
      throw error;
    }
    let data = {};
    try {
      data = await response.json();
    } catch {
      data = {};
    }
    if (!response.ok) {
      const error = new Error(responseErrorMessage(response.status, data.error));
      error.status = response.status;
      error.data = data;
      throw error;
    }
    return data;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function shareLocalSkillWithCatsCo(
  skillName,
  expectedBotUid,
  expectedUserUid,
  { confirmPublish = false } = {},
) {
  const body = {
    skillName,
    expectedBotUid,
    expectedUserUid,
    ...(confirmPublish ? { confirmPublish: true } : {}),
  };
  // A valid local SkillHub cookie may belong to a previously signed-in
  // CatsCo user. Always exchange the current XiaoBa CatsCo identity before
  // publishing so a stale session cannot attribute the Skill to that user.
  await localRequest('POST', '/api/skillhub/auth/catsco', {});
  return localRequest('POST', '/api/skillhub/share-local-skill', body);
}

function hasUsableLocalSkillPayload(response) {
  const skills = Array.isArray(response) ? response : (response?.skills || []);
  return skills.length === 0 || skills.some((skill) => (
    skill && typeof skill === 'object' && Object.keys(skill).length > 0
  ));
}

async function getLocalSkillsWithFallback() {
  try {
    const response = await localRequest('GET', '/api/store');
    if (hasUsableLocalSkillPayload(response)) return response;
  } catch (error) {
    if (error?.status !== 404) throw error;
  }
  return localRequest('GET', '/api/skills-all');
}

const RAW_UPLOAD_QUERY = 'raw=1';
const RAW_UPLOAD_FILE_NAME_HEADER = 'X-CatsCo-File-Name';
const RAW_UPLOAD_FILE_SIZE_HEADER = 'X-CatsCo-File-Size';
const UPLOAD_INCOMPLETE_CODE = 'upload_incomplete';
const UPLOAD_RESPONSE_INTERRUPTED_CODE = 'upload_response_interrupted';
const UPLOAD_TOO_LARGE_CODE = 'upload_too_large';
// A deploy briefly drops every upload connection while containers restart.
// Retry those transport failures for roughly half a minute (2+4+8+15s of
// pauses) before surfacing the error, so a file selected during a rollout
// still lands instead of vanishing with the page refresh.
const UPLOAD_TRANSPORT_RETRY_DELAYS_MS = [2000, 4000, 8000, 15000];
const UPLOAD_GATEWAY_RETRY_STATUSES = new Set([502, 503, 504]);

function rawUploadHeaders(file, authToken = '') {
  const headers = {
    [RAW_UPLOAD_FILE_NAME_HEADER]: encodeURIComponent(file?.name || 'upload'),
    [RAW_UPLOAD_FILE_SIZE_HEADER]: String(file?.size ?? 0),
  };
  if (file?.type) headers['Content-Type'] = file.type;
  if (authToken) headers.Authorization = `Bearer ${authToken}`;
  return headers;
}

function uploadResponseInterruptedMessage(path) {
  if (path.startsWith('/api/mobile-upload/sessions/')) {
    return '上传响应中断，无法确认是否成功；请刷新页面查看“已上传”列表，确认后再重试。';
  }
  return '上传响应中断，无法确认是否成功；请检查网络后重新选择该文件。';
}

async function readUploadResponse(response, path) {
  let raw;
  try {
    raw = await response.text();
  } catch (cause) {
    const error = new Error(uploadResponseInterruptedMessage(path));
    error.code = UPLOAD_RESPONSE_INTERRUPTED_CODE;
    error.status = response.status;
    error.cause = cause;
    throw error;
  }
  let data = {};
  if (raw) {
    try {
      data = JSON.parse(raw);
    } catch {
      if (response.status === 413 || raw.includes('413') || raw.includes('Payload Too Large')) {
        const error = new Error('Payload Too Large');
        error.code = UPLOAD_TOO_LARGE_CODE;
        error.status = response.status;
        throw error;
      }
      const error = new Error(
        response.ok
          ? 'Upload failed: invalid server response'
          : responseErrorMessage(response.status, `Upload failed with HTTP ${response.status}`),
      );
      error.status = response.status;
      throw error;
    }
  }
  if (!response.ok) {
    const message = response.status < 500 && data.code === UPLOAD_INCOMPLETE_CODE
      ? '上传过程中断，请重新选择该文件后重试。'
      : responseErrorMessage(response.status, data.error || `Upload failed with HTTP ${response.status}`);
    const error = new Error(message);
    error.code = data.code || (response.status === 413 ? UPLOAD_TOO_LARGE_CODE : 'upload_failed');
    error.status = response.status;
    error.retryable = data.retryable === true;
    error.data = data;
    throw error;
  }
  return data;
}

function waitForUploadRetry(delayMs) {
  return new Promise((resolve) => {
    setTimeout(resolve, delayMs);
  });
}

async function uploadRawFile(path, file, { authToken = '' } = {}) {
  let incompleteRetries = 0;
  let transportRetries = 0;
  while (true) {
    let response;
    try {
      response = await fetch(`${API_BASE}${path}`, {
        method: 'POST',
        headers: rawUploadHeaders(file, authToken),
        body: file,
      });
    } catch (cause) {
      if (transportRetries < UPLOAD_TRANSPORT_RETRY_DELAYS_MS.length) {
        await waitForUploadRetry(UPLOAD_TRANSPORT_RETRY_DELAYS_MS[transportRetries]);
        transportRetries += 1;
        continue;
      }
      const error = new Error('上传连接中断，请检查网络后重试。');
      error.code = 'upload_network_error';
      error.cause = cause;
      throw error;
    }

    if (
      UPLOAD_GATEWAY_RETRY_STATUSES.has(response.status)
      && transportRetries < UPLOAD_TRANSPORT_RETRY_DELAYS_MS.length
    ) {
      // The gateway answered on behalf of a stack that is still restarting.
      // Retrying beats failing the file outright: in rare cases (a cut
      // connection, a slow upstream) an upload that was already stored may
      // be stored again, but a duplicate beats a vanished attachment.
      try {
        await response.body?.cancel?.();
      } catch {
        // Cancelling the rejected body is best effort only.
      }
      await waitForUploadRetry(UPLOAD_TRANSPORT_RETRY_DELAYS_MS[transportRetries]);
      transportRetries += 1;
      continue;
    }

    try {
      return await readUploadResponse(response, path);
    } catch (error) {
      if (response.status === 429) error.retryAfter = response.headers?.get?.('Retry-After');
      const canRetry = incompleteRetries === 0
        && error?.code === UPLOAD_INCOMPLETE_CODE
        && error?.retryable === true;
      if (!canRetry) throw error;
      incompleteRetries += 1;
    }
  }
}

export const api = {
  ...authApi,
  getMe: options => request('GET', '/api/me', undefined, options),
  getYearReview: (year = 2026, { signal } = {}) => request(
    'GET',
    `/api/me/year-review?year=${encodeURIComponent(year)}`,
    undefined,
    { signal },
  ),
  getUserReferrals: ({ signal } = {}) => request('GET', '/api/user-referrals', undefined, { signal, timeoutMs: 15_000 }),
  createUserReferralCode: () => request('POST', '/api/user-referrals/codes', undefined, { timeoutMs: 20_000 }),
  getWikiMemoryAvailability: ({ signal } = {}) => request('GET', '/api/memories/availability', undefined, { signal }),
  getWikiInjection: (agentUid, eventId, signal) => request(
    'GET', `/api/agents/${encodeURIComponent(agentUid)}/wiki-injections/${encodeURIComponent(eventId)}`,
    undefined, { signal },
  ),
  voteOnWikiInjection: (agentUid, eventId, wikiId, vote) => request(
    'PUT', `/api/agents/${encodeURIComponent(agentUid)}/wiki-injections/${encodeURIComponent(eventId)}`,
    { wiki_id: wikiId, vote },
  ),
  getWikiMemoryCatalog: (agentUid, { topicId, cursor, signal } = {}) => {
    const query = new URLSearchParams({ limit: '100' });
    if (topicId) query.set('topic_id', topicId);
    if (cursor) query.set('cursor', cursor);
    return request('GET', `/api/agents/${encodeURIComponent(agentUid)}/memories?${query}`, undefined, { signal });
  },
  getWikiMemoryDocument: (agentUid, id, { signal } = {}) => request(
    'GET', `/api/agents/${encodeURIComponent(agentUid)}/memories/${encodeURIComponent(id)}`, undefined, { signal },
  ),
  createSTTSession: () => request('POST', '/api/stt/sessions'),
  getRelayAdminAccess: () => request('GET', '/api/admin/relay/access'),
  relayAdminProxyURL: (path) => `/api/admin/relay${path}`,
  // 应用目录（服务 agent 订阅清单；设计 §3.3-9）：清单跟账号，变更即时同步在线 MCP 会话。
  // 内测门（2026-10-16）：catalog/access 汇报本账号是否可见入口（非白名单静默隐藏）。
  getServiceAgentsCatalogAccess: () => request('GET', '/api/service-agents/catalog/access'),
  getServiceAgentsCatalog: () => request('GET', '/api/service-agents/catalog'),
  // 含已下架：下架后目录看不到，但本人要能重新上架或彻底删除。
  getMyServiceAgents: () => request('GET', '/api/service-agents/mine'),
  addServiceAgentSubscription: (slug) => (
    request('PUT', `/api/service-agents/${encodeURIComponent(slug)}/subscription`)
  ),
  removeServiceAgentSubscription: (slug) => (
    request('DELETE', `/api/service-agents/${encodeURIComponent(slug)}/subscription`)
  ),
  // 上架自己的 agent（白名单 uid）：worker=由本机 service-run-worker 执行；http=转发到自建服务。
  publishServiceAgent: (payload) => request('POST', '/api/service-agents/publish', payload),
  // 收回分享（下架）：只有发布者本人能调用；下架后目录与 tools/list 立即不可见，
  // 已缓存工具名的客户端再调用会拿到 agent_not_found。重新发布会恢复上架。
  unpublishServiceAgent: (slug) => request('DELETE', `/api/service-agents/${encodeURIComponent(slug)}`),
  // 彻底删除（仅限已下架；账本保留）
  purgeServiceAgent: (slug) => request('DELETE', `/api/service-agents/${encodeURIComponent(slug)}/purge`),
  // 丢弃「自述建议」（应用自己建议的对外描述）。采纳不走上行：那是发布，
  // 面板把建议预填进编辑表单，由人确认后走 publish。
  dismissServiceAgentSelfIntro: (slug) => (
    request('DELETE', `/api/service-agents/${encodeURIComponent(slug)}/self-intro`)
  ),
  // 本机 worker 凭据（per-user）：凭据只能认领自己名下应用的 run，明文只在创建时返回一次。
  listServiceWorkerCredentials: () => request('GET', '/api/service-worker/credentials'),
  createServiceWorkerCredential: (label) => request('POST', '/api/service-worker/credentials', { label }),
  revokeServiceWorkerCredential: (id) => request('DELETE', `/api/service-worker/credentials/${encodeURIComponent(id)}`),
  getPushConfig: (signal) => request('GET', '/api/push/config', undefined, { signal }),
  subscribePush: (subscription, registrationID, signal) => (
    request('POST', '/api/push/subscriptions', { ...subscription, registration_id: registrationID }, { signal })
  ),
  sendPushTest: (registrationID) => (
    request('POST', '/api/push/test', { registration_id: registrationID })
  ),
  unsubscribePush: (endpoint, authToken = getToken(), registrationID = getPushRegistrationID()) => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), PUSH_UNSUBSCRIBE_TIMEOUT_MS);
    return request('DELETE', '/api/push/subscriptions', { endpoint, registration_id: registrationID }, {
      authToken,
      signal: controller.signal,
    }).finally(() => window.clearTimeout(timer));
  },
  unsubscribeAllPushRegistrations: (endpoint) => request(
    'DELETE',
    '/api/push/subscriptions',
    { endpoint, all_registrations: true },
  ),
  unsubscribePushRegistration: (registrationID = getPushRegistrationID()) => request(
    'DELETE',
    '/api/push/subscriptions',
    { registration_id: registrationID },
  ),
  updateMe: (displayName, avatarUrl) =>
    request('POST', '/api/me/update', { display_name: displayName, avatar_url: avatarUrl }),

  syncSkillHubPublisherProfile: () =>
    request('POST', '/api/skillhub/publisher-profile/sync', {}),

  getFriends: () => request('GET', '/api/friends'),
  getPendingRequests: (agentUid = '') => request('GET', `/api/friends/pending${agentUid ? `?agent_uid=${encodeURIComponent(agentUid)}` : ''}`),
  sendFriendRequest: (userId, message) =>
    request('POST', '/api/friends/request', { user_id: userId, message }),
  acceptFriend: (userId) =>
    request('POST', '/api/friends/accept', { user_id: userId }),
  acceptAgentFriend: (agentUid, userId) =>
    request('POST', '/api/friends/accept', { agent_uid: agentUid, user_id: userId }),
  rejectFriend: (userId) =>
    request('POST', '/api/friends/reject', { user_id: userId }),
  rejectAgentFriend: (agentUid, userId) =>
    request('POST', '/api/friends/reject', { agent_uid: agentUid, user_id: userId }),
  blockUser: (userId) =>
    request('POST', '/api/friends/block', { user_id: userId }),
  removeFriend: (userId) =>
    request('DELETE', `/api/friends/remove?user_id=${userId}`),

  searchUsers: (q, mode = 'name') =>
    request('GET', `/api/users/search?q=${encodeURIComponent(q)}&mode=${encodeURIComponent(mode)}`),

  // Send message via REST
  sendMessage: (topicId, content, replyTo, mentions = []) => {
    const payload = { topic_id: topicId };

    if (typeof content === 'string') {
      payload.type = 'text';
      payload.content = content;
    } else if (content && typeof content === 'object') {
      payload.type = content.type || content.msg_type || 'text';
      if (Array.isArray(content.content_blocks) && content.content_blocks.length > 0) {
        payload.content_blocks = content.content_blocks;
      }
      if (content.mode) payload.mode = content.mode;
      if (content.role) payload.role = content.role;
      if (content.metadata) payload.metadata = content.metadata;
      if (content.client_msg_id) payload.client_msg_id = content.client_msg_id;
      if (typeof content.content === 'string') {
        payload.content = content.content;
      } else if (content.payload || content.type || content.metadata) {
        payload.content = JSON.stringify(content);
      } else {
        payload.content = JSON.stringify(content);
      }
    } else {
      payload.type = 'text';
      payload.content = String(content ?? '');
    }

    if (replyTo) payload.reply_to = replyTo;
    if (Array.isArray(mentions) && mentions.length > 0) payload.mentions = mentions;
    return request('POST', '/api/messages/send', payload);
  },

  createArtifactContextSnapshot: (snapshot, options = {}) => {
    const previewSession = wsArtifactPreviewSession;
    return request(
      'POST',
      '/api/artifact-context/snapshots',
      {
        ...snapshot,
        ...(previewSession ? { preview_session: previewSession } : {}),
      },
      options,
    );
  },
  invalidateArtifactContextSnapshot: (contextRef, options = {}) => request(
    'DELETE',
    '/api/artifact-context/snapshots',
    { context_ref: contextRef },
    options,
  ),
  createArtifactTask: (task, options = {}) => {
    const previewSession = wsArtifactPreviewSession;
    return request(
      'POST',
      '/api/artifact-tasks',
      {
        ...task,
        ...(previewSession ? { preview_session: previewSession } : {}),
      },
      options,
    );
  },
  getArtifactTask: (taskId, options = {}) => request(
    'GET',
    `/api/artifact-tasks?task_id=${encodeURIComponent(String(taskId || ''))}`,
    undefined,
    options,
  ),
  failArtifactTask: (taskId, options = {}) => request(
    'DELETE',
    '/api/artifact-tasks',
    { task_id: taskId },
    options,
  ),
  artifactRuntimeRequest: (runtimeRequest, options = {}) => {
    const previewSession = wsArtifactPreviewSession;
    return request(
      'POST',
      '/api/artifact-runtime',
      {
        ...runtimeRequest,
        ...(previewSession ? { preview_session: previewSession } : {}),
      },
      options,
    );
  },

  // REST fallback for message history
  getMessages: (topicId, limit, offset, latest = false, beforeId = 0, options = {}) =>
    request(
      'GET',
      `/api/messages?topic_id=${encodeURIComponent(topicId)}&limit=${limit || 50}&offset=${offset || 0}${latest ? '&latest=1' : ''}${beforeId > 0 ? `&before_id=${encodeURIComponent(beforeId)}` : ''}${Number(options.aroundId) > 0 ? `&around_id=${encodeURIComponent(options.aroundId)}` : ''}`,
      undefined,
      options,
    ),
  getMessageSearch: (query, searchType = 'all', options = {}) =>
    request(
      'GET',
      `/api/messages/search?q=${encodeURIComponent(query)}&type=${encodeURIComponent(searchType)}`,
      undefined,
      { timeoutMs: 10_000, ...options },
    ),
  getTaskCounts: (excluded, options) => request('POST', '/api/conversations/task-counts', { excluded }, options),
  getConversations: (options) => request('GET', '/api/conversations', undefined, options),
  forkConversation: (payload, options = {}) => request('POST', '/api/conversations/fork', payload, options),
  getConversationFork: ({ requestId, topicId }, options = {}) => request(
    'GET',
    `/api/conversations/fork?${requestId ? `request_id=${encodeURIComponent(requestId)}` : `topic_id=${encodeURIComponent(topicId)}`}`,
    undefined,
    options,
  ),
  cancelConversationFork: ({ requestId }, options = {}) => request(
    'DELETE',
    `/api/conversations/fork?request_id=${encodeURIComponent(requestId)}`,
    undefined,
    options,
  ),
  setConversationNotificationsMuted: (topicId, muted) => request(
    'PUT',
    '/api/conversations/notification-preferences',
    { topic_id: topicId, muted: Boolean(muted) },
  ),
  getProjects: () => request('GET', '/api/projects'),
  createProject: (name) => request('POST', '/api/projects', { name }),
  renameProject: (projectId, name) => request('PATCH', '/api/projects', { project_id: projectId, name }),
  deleteProject: (projectId) => request('DELETE', `/api/projects?project_id=${encodeURIComponent(projectId)}`),
  assignProjectTopic: (projectId, topicId) => request('POST', '/api/projects/topic', { project_id: projectId, topic_id: topicId }),
  removeProjectTopic: (topicId) => request('DELETE', `/api/projects/topic?topic_id=${encodeURIComponent(topicId)}`),
  updateConversationTitle: (topicId, name) => request('PATCH', '/api/conversations', { topic_id: topicId, name }),
  getRelayConfig: (options = {}) => request('GET', '/api/relay/config', undefined, options),
  getRelayCommercial: (options = {}) => request('GET', '/api/relay/commercial', undefined, options),
  getModelCreditAccount: (options = {}) => request('GET', '/api/relay/credits', undefined, options),
  redeemRelayInvite,
  getCommercialCatalog: (options = {}) => request('GET', '/api/relay/commercial/catalog', undefined, options),
  getCommercialOrders: (orderNo = '', options = {}) => request('GET', `/api/relay/commercial/orders${orderNo ? `?order_no=${encodeURIComponent(orderNo)}` : ''}`, undefined, options),
  createCommercialOrder: (planId, channel, clientRequestId, options = {}) => request('POST', '/api/relay/commercial/orders', {
    plan_id: planId,
    channel,
    client_request_id: clientRequestId,
  }, options),
  createCreditTopupOrder: (amountFen, clientRequestId, options = {}) => request('POST', '/api/relay/commercial/orders', {
    kind: 'credit_topup', amount_fen: amountFen, channel: 'alipay_page', client_request_id: clientRequestId,
  }, options),
  getCloudWorkerUpgradeQuote: (name, plan, options = {}) => request('GET', `/api/cloud-workers/upgrade?${new URLSearchParams({ name, plan })}`, undefined, options),
  getCloudWorkerUpgradeConfiguration: (name, options = {}) => request('GET', `/api/cloud-workers/upgrade?${new URLSearchParams({ name, view: 'configuration' })}`, undefined, options),
  getCloudWorkerUpgradeOperation: (operationId, options = {}) => request('GET', `/api/cloud-workers/upgrade?${new URLSearchParams({ operation_id: operationId })}`, undefined, options),
  upgradeCloudWorker: (name, plan, quoteId, clientRequestId, options = {}) => request('POST', '/api/cloud-workers/upgrade', {
    name, plan, quote_id: quoteId, client_request_id: clientRequestId,
  }, options),
  cancelCommercialOrder: (orderNo, options = {}) => request('POST', '/api/relay/commercial/orders/cancel', { order_no: orderNo }, options),
  confirmCommercialTestPayment: (orderNo) => request('POST', '/api/relay/commercial/orders/test-confirm', { order_no: orderNo }),
  claimCommercialTrial: () => request('POST', '/api/relay/commercial/trial/claim', {}),
  createRelaySession: () => request('POST', '/api/relay/session', {}),
  getRelayKey: (options = {}) => request('GET', '/api/relay/key', undefined, options),
  getRelayUsage: ({ model, source, scope } = {}) => {
    const params = new URLSearchParams();
    if (model) params.set('model', model);
    if (source) params.set('source', source);
    if (scope) params.set('scope', scope);
    const query = params.toString();
    return request('GET', `/api/relay/usage${query ? `?${query}` : ''}`);
  },
  createRelayKey: (name) => request('POST', '/api/relay/key', name ? { name } : {}),
  rotateRelayKey: () => request('POST', '/api/relay/key/rotate', {}),
  revealRelayKey: () => request('POST', '/api/relay/key/reveal', {}),
  revokeRelayKey: () => request('DELETE', '/api/relay/key'),

  getOnlineStatus: () => request('GET', '/api/users/online'),

  createDeviceConnectorPairing: (deviceName) =>
    request('POST', '/api/device-connectors/pairings', {
      device_name: deviceName || '',
      capabilities: [
        'read_file',
        'send_file',
        'resolve_common_directory',
        'glob',
        'grep',
        'skillhub.localWorkspace.get',
        'skillhub.localWorkspace.pagination.v1',
        'skillhub.localSkill.share',
        'skillhub.localSkill.finalize',
        'skillhub.localBot.switch',
        'knowledge.document.list',
        'knowledge.document.read',
      ],
    }),
  getDeviceConnectorPairing: (pairingId) =>
    request('GET', `/api/device-connectors/pairings/${encodeURIComponent(pairingId)}`),
  getCatsCoDesktopReleases: () => request('GET', '/api/catsco/desktop-releases'),
  getGroupDeviceShares: (topicId, options) => request('GET', `/api/groups/device-shares?${new URLSearchParams({ topic_id: topicId })}`, undefined, options),
  setGroupDeviceShare: (payload) => request('POST', '/api/groups/device-shares', payload),
  getDevices: (options = {}) => request('GET', '/api/devices', undefined, options),
  getConversationDevice: (topicId, agentId, options) => request('GET', `/api/conversations/device-selection?${new URLSearchParams({ topic_id: topicId, agent_id: String(agentId) })}`, undefined, options),
  confirmConversationDevice: (topicId, agentId, deviceId, revision, ownerUid) => request('POST', `/api/conversations/device-selection?${new URLSearchParams({ topic_id: topicId, agent_id: String(agentId) })}`, { device_id: deviceId, expected_revision: revision, ...(ownerUid ? { owner_uid: ownerUid } : {}) }),
  unlinkDevice: (deviceId) => request('DELETE', `/api/devices/${encodeURIComponent(deviceId)}`),
  getDeviceAudit: (limit = 20) => request('GET', `/api/devices/audit?limit=${limit}`),

  // Virtual employee roster
  getAgents: (options) => request('GET', '/api/agents', undefined, options),
  getKnowledgeWikiManifest: (agentUid, options = {}) =>
    request('GET', `/api/agents/${encodeURIComponent(agentUid)}/knowledge/manifest`, undefined, options),
  getKnowledgeWikiWebSocketTicket: (agentUid, options = {}) =>
    request('GET', `/api/agents/${encodeURIComponent(agentUid)}/knowledge/ws-ticket`, undefined, options),
  readMemorySource: (agentUid, query, options = {}) =>
    request('POST', `/api/agents/${encodeURIComponent(agentUid)}/memory-sources`, query, { timeoutMs: 30_000, ...options }),
  queryDailyNotes: (agentUid, query, options = {}) =>
    request('POST', `/api/agents/${encodeURIComponent(agentUid)}/daily-notes`, query, { timeoutMs: 30_000, ...options }),
  issueKnowledgeWikiHandoff: (agentUid) =>
    request('POST', `/api/agents/${encodeURIComponent(agentUid)}/knowledge/handoff`, {}),
  getAgentQuota: (agentUid) => request('GET', `/api/agents/quota?uid=${encodeURIComponent(agentUid)}`),
  openAgent: (agentUid) => request('POST', '/api/agents/open', { agent_uid: agentUid }),
  createDesktopConnectSession: () => request('POST', '/api/desktop-connect/session', {}),
  getDesktopConnectStatus: (code) =>
    request('GET', `/api/desktop-connect/status?code=${encodeURIComponent(code)}`),
  getAgentEntries: (agentUid) => request('GET', `/api/agent-entries?agent_uid=${encodeURIComponent(agentUid)}`),
  createAgentEntry: (agentUid, channel, channelAppId = '', accessMode = 'approval_required') =>
    request('POST', '/api/agent-entries', {
      agent_uid: agentUid,
      channel,
      access_mode: accessMode,
      ...(channelAppId ? { channel_app_id: channelAppId } : {}),
    }),
  regenerateAgentEntry: (entryId) =>
    request('POST', `/api/agent-entries/${encodeURIComponent(entryId)}/regenerate`, {}),
  getAgentChannelBindings: (agentUid) =>
    request('GET', `/api/channel-agent-bindings?agent_uid=${encodeURIComponent(agentUid)}`),
  getChannelAgentEntryPreview: (sceneKey) =>
    request('GET', `/api/channel-agent-entry/preview?scene_key=${encodeURIComponent(sceneKey)}`),
  confirmChannelAgentBinding: (payload) =>
    request('POST', '/api/channel-agent-bindings/confirm', payload),
  linkChannelAgentBindingUser: (payload) =>
    request('POST', '/api/channel-agent-bindings/link-user', payload),
  createChannelIdentityMobileLink: (agentUid, channel, entryId = null) =>
    request('POST', '/api/channel-agent-bindings/mobile-link', {
      agent_uid: agentUid,
      channel,
      ...(entryId ? { entry_id: entryId } : {}),
    }),
  createChannelGroupMobileLink: (groupId, topicId, channel) =>
    request('POST', '/api/channel-agent-bindings/group-mobile-link', {
      group_id: groupId,
      topic_id: topicId,
      channel,
    }),
  getChannelPrivateBindings: ({ agentUid, groupId, topicId }) => {
    const params = new URLSearchParams();
    if (agentUid) params.set('agent_uid', agentUid);
    if (groupId) params.set('group_id', groupId);
    if (topicId) params.set('topic_id', topicId);
    return request('GET', `/api/channel-private-bindings?${params.toString()}`);
  },
  unlinkChannelPrivateBinding: ({ bindingKey, agentUid, groupId, topicId, selectedAt }) =>
    request('DELETE', '/api/channel-private-bindings', {
      binding_key: bindingKey,
      ...(agentUid ? { agent_uid: agentUid } : {}),
      ...(groupId ? { group_id: groupId } : {}),
      ...(topicId ? { topic_id: topicId } : {}),
      selected_at: selectedAt,
    }),
  getWeixinClawBotQRCodeStatus: (sceneKey, qrcode) =>
    request('GET', `/api/channel-agent-bindings/weixin-clawbot/qrcode-status?scene_key=${encodeURIComponent(sceneKey)}&qrcode=${encodeURIComponent(qrcode)}`),

  // Groups
  createGroup: (name, memberIds, { kind } = {}) => request('POST', '/api/groups/create', {
    name,
    member_ids: memberIds,
    ...(kind ? { kind } : {}),
  }),
  getGroups: (options) => request('GET', '/api/groups', undefined, options),
  getGroupInfo: (groupId) => request('GET', `/api/groups/info?id=${groupId}`),
  updateGroup: (groupId, name, avatarUrl) =>
    request('POST', '/api/groups/update', { group_id: groupId, name, avatar_url: avatarUrl }),
  inviteToGroup: (groupId, userIds) => request('POST', '/api/groups/invite', { group_id: groupId, user_ids: userIds }),
  resolveGroupInviteRequest: (groupId, requestId, action) =>
    request('POST', '/api/groups/invite/resolve', { group_id: groupId, request_id: requestId, action }),
  leaveGroup: (groupId) => request('POST', '/api/groups/leave', { group_id: groupId }),
  kickMember: (groupId, userId) => request('POST', '/api/groups/kick', { group_id: groupId, user_id: userId }),
  disbandGroup: (groupId) => request('POST', '/api/groups/disband', { group_id: groupId }),
  updateMemberRole: (groupId, userId, role) => request('POST', '/api/groups/role', { group_id: groupId, user_id: userId, role }),
  muteMember: (groupId, userId) => request('POST', '/api/groups/mute', { group_id: groupId, user_id: userId }),
  unmuteMember: (groupId, userId) => request('POST', '/api/groups/unmute', { group_id: groupId, user_id: userId }),
  setGroupAnnouncement: (groupId, announcement) =>
    request('POST', '/api/groups/announcement', { group_id: groupId, announcement }),

  // Bot management
  getMyBots: (options) => request('GET', '/api/bots', undefined, options),
  getBotBodyStatus: (uid) => request('GET', `/api/bots/body-status?uid=${encodeURIComponent(uid)}`),
  getBotInviteCode: (uid) => request('GET', `/api/bots/invite-code?uid=${uid}`),
  generateBotInviteCode: (uid) => request('POST', `/api/bots/invite-code?uid=${uid}`, {}),
  revokeBotInviteCode: (uid) => request('DELETE', `/api/bots/invite-code?uid=${uid}`, {}),
  redeemBotInviteCode: (code) => request('POST', '/api/bots/invite/redeem', { code }),
  createBot: ({ username, display_name, role, description }) =>
    request('POST', '/api/bots', { username, display_name, role, description }),

  // Cloud virtual employee control plane (云托管)
  getCloudWorkers: (options = {}) => request('GET', '/api/cloud-workers', undefined, options),
  getCloudWorkerMeta: () => request('GET', '/api/cloud-workers/meta'),
  createCloudWorker: ({ username, display_name, role, description }) =>
    request('POST', '/api/cloud-workers', { username, display_name, role, description }, { timeoutMs: 630_000 }),
  updateCloudWorker: (name, payload = {}) =>
    request('POST', `/api/cloud-workers/${encodeURIComponent(name)}/update?async=1`, payload, { timeoutMs: 15_000 }),
  getCloudWorkerOperation: (name, operationID) => request(
    'GET',
    `/api/cloud-workers/${encodeURIComponent(name)}/operation?id=${encodeURIComponent(operationID)}`,
    undefined,
    { timeoutMs: 15_000 },
  ),
  rollbackCloudWorker: (name, payload = {}) =>
    request('POST', `/api/cloud-workers/${encodeURIComponent(name)}/rollback?async=1`, payload, { timeoutMs: 15_000 }),
  resetCloudWorker: (name, payload = {}) =>
    request('POST', `/api/cloud-workers/${encodeURIComponent(name)}/reset?async=1`, payload, { timeoutMs: 15_000 }),
  updateBot: (uid, {
    display_name,
    avatar_url,
    role,
    description,
    artifact_upload_enabled,
    skill_mutation_mode,
  }) =>
    request('PATCH', `/api/bots?uid=${uid}`, {
      display_name,
      avatar_url,
      role,
      description,
      artifact_upload_enabled,
      skill_mutation_mode,
    }),
  deleteBot: (uid) => request('DELETE', `/api/bots?uid=${uid}`),
  generateAssistantPortrait: (prompt, reference, signal) => request('POST',
    reference ? '/v1/images/edits' : '/v1/images/generations', {
      prompt, size: '1024x1024', quality: 'medium', n: 1, output_format: 'jpeg',
      ...(reference ? { images: [{ image_url: reference }] } : {}),
    }, { signal }),
  setBotVisibility: (uid, visibility) => request('PATCH', `/api/bots/visibility?uid=${uid}&v=${visibility}`),
  setBotSkillsVisibility: (uid, visibility) => request(
    'PATCH',
    `/api/bots/skills-visibility?uid=${encodeURIComponent(uid)}&v=${encodeURIComponent(visibility)}`,
  ),
  getBotModelConfig: (uid, { includeUsage = false } = {}) =>
    request('GET', `/api/bots/model-config?uid=${uid}${includeUsage ? '&include_usage=1' : ''}`),
  updateBotModelConfig: (uid, modelConfig) => request('PATCH', `/api/bots/model-config?uid=${uid}`, modelConfig),
  getConversationModelConfig: (uid, topicId) => request(
    'GET',
    `/api/conversations/model?uid=${encodeURIComponent(uid)}&topic_id=${encodeURIComponent(topicId)}`,
  ),
  updateConversationModelConfig: (uid, topicId, modelConfig) => request(
    'PATCH',
    `/api/conversations/model?uid=${encodeURIComponent(uid)}&topic_id=${encodeURIComponent(topicId)}`,
    modelConfig,
  ),
  getSkillSummarySetting: (uid) => request('GET', `/api/bots/skill-summaries?uid=${encodeURIComponent(uid)}`),
  setSkillSummarySetting: (uid, enabled, revision) => request(
    'PUT', `/api/bots/skill-summaries?uid=${encodeURIComponent(uid)}`, { enabled, revision },
  ),
  getBotDefinitionSkills: (uid) => request('GET', `/api/bots/definition/skills?uid=${encodeURIComponent(uid)}`),
  getBotDefinitionPrompt: (uid, options = {}) => request(
    'GET',
    `/api/bots/definition?uid=${encodeURIComponent(uid)}`, undefined, { timeoutMs: 10_000, ...options },
  ),
  getAgentPrompt: (uid, options = {}) => request(
    'GET',
    `/api/agents/prompt?uid=${encodeURIComponent(uid)}`, undefined, { timeoutMs: 10_000, ...options },
  ),
  getAnnualReport: (year, signal, uid) => request('GET',
    '/api/annual-report?year=' + year + '&uid=' + encodeURIComponent(uid || ''), undefined, {signal, timeoutMs: 10000}),
  generateAnnualReport: (year, topics, uid, model, retryOf) => request('POST',
    '/api/annual-report?year=' + year + '&uid=' + encodeURIComponent(uid || ''),
    {timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone, topics, confirmed:true, model, retryOf}, {timeoutMs:30000}),
  previewBotPrompt: (uid, prompt, question, signal, options = {}) => request('POST',
    `/api/bots/definition/prompt-preview?uid=${encodeURIComponent(uid)}${options.curation ? '&purpose=curation' : ''}`,
    { prompt, question, ...(options.curation && options.searchQuery ? { search_query: options.searchQuery } : {}),
      ...(options.curation && options.posterJPEG ? { poster_jpeg: options.posterJPEG } : {}) }, { signal }),
  updateBotDefinitionPrompt: (uid, revision, prompt) => request(
    'PATCH',
    `/api/bots/definition/prompt?uid=${encodeURIComponent(uid)}`,
    { revision, prompt },
  ),
  updateBotPromptVisibility: (uid, visibility) => request(
    'PATCH',
    `/api/bots/definition/prompt-visibility?uid=${encodeURIComponent(uid)}`,
    { prompt_visibility: visibility },
  ),
  getAgentSkills: (uid, options = {}) => request('GET', `/api/agents/skills?uid=${encodeURIComponent(uid)}`, undefined, options),
  getAgentSkillVersions: (uid, skillId, { limit = 20, beforeRevision = 0 } = {}) => {
    const params = new URLSearchParams({
      uid: String(uid),
      skill_id: String(skillId),
      limit: String(limit),
    });
    if (beforeRevision > 0) params.set('before_revision', String(beforeRevision));
    return request('GET', `/api/agents/skill-versions?${params}`);
  },
  updateBotDefinitionSkills: (uid, revision, skills) => request(
    'PATCH',
    `/api/bots/definition/skills?uid=${encodeURIComponent(uid)}`,
    { revision, skills: toWritableBotSkillRefs(skills) },
  ),
  updateBotDefinitionServiceAgents: (uid, revision, serviceAgents) => request(
    'PATCH',
    `/api/bots/definition/service-agents?uid=${encodeURIComponent(uid)}`,
    { revision, serviceAgents },
  ),
  switchLocalBot: (botUid) => localRequest('POST', '/api/cats/switch-bot', { botUid }),
  getLocalCatsStatus: () => localRequest('GET', '/api/cats/status'),
  getLocalSkills: getLocalSkillsWithFallback,
  getLocalStatusDetails: () => localRequest('GET', '/api/status/details'),
  shareLocalSkill: shareLocalSkillWithCatsCo,
  searchSkillHubSkills: (query = '', options = {}) => {
    const params = new URLSearchParams();
    if (query) params.set('q', query);
    if (options.category) params.set('category', options.category);
    if (options.searchMode === 'name') params.set('search_mode', 'name');
    const suffix = params.toString() ? `?${params}` : '';
    return request('GET', `/api/skillhub/skills${suffix}`);
  },
  getSkillHubSkill: (skillId, options = {}) => request(
    'GET',
    `/api/skillhub/skills/${encodeSkillHubID(skillId)}`,
    undefined,
    options,
  ),
  getSkillHubVersions: (skillId, options = {}) => request(
    'GET',
    `/api/skillhub/skills/${encodeSkillHubID(skillId)}/versions`,
    undefined,
    options,
  ),
  getSkillHubVersion: (skillId, version, options = {}) => request(
    'GET',
    `/api/skillhub/skills/${encodeSkillHubID(skillId)}/versions/${encodeURIComponent(version)}`,
    undefined,
    options,
  ),
  getSkillHubPublicationCapabilities: (options = {}) => request(
    'GET',
    '/api/skillhub/publications/capabilities',
    undefined,
    options,
  ),
  getSkillHubPublicationEntryByRequest: (requestId, options = {}) => request(
    'GET',
    `/api/skillhub/publications/requests/${encodeURIComponent(requestId)}`,
    undefined,
    options,
  ),
  getSkillHubPublicationSourceStatus: (entryRequestId, options = {}) => request(
    'GET',
    `/api/skillhub/publications/entries/${encodeURIComponent(entryRequestId)}/source-status`,
    undefined,
    options,
  ),
  getSkillHubPublicationCaptureStatus: (entryRequestId, options = {}) => request(
    'GET',
    `/api/skillhub/publications/entries/${encodeURIComponent(entryRequestId)}/capture-status`,
    undefined,
    options,
  ),
  getSkillHubPublicationCloudStatus: (entryRequestId, options = {}) => request(
    'GET',
    `/api/skillhub/publications/entries/${encodeURIComponent(entryRequestId)}/cloud-status`,
    undefined,
    options,
  ),
  getSkillHubPublicationValidationReport: (entryRequestId, options = {}) => request(
    'GET',
    `/api/skillhub/publications/commit/entries/${encodeURIComponent(entryRequestId)}/report`,
    undefined,
    options,
  ),
  getSkillHubPublicationRepairContext: (entryRequestId, options = {}) => request(
    'GET',
    `/api/skillhub/publications/commit/entries/${encodeURIComponent(entryRequestId)}/repair-context`,
    undefined,
    options,
  ),
  getSkillHubPublicationRepairTask: (entryRequestId, options = {}) => {
    if (typeof entryRequestId !== 'string' || !/^pubentry_[a-f0-9]{32}$/.test(entryRequestId)) {
      return Promise.reject(new Error('发布记录标识无效。'));
    }
    return request('GET', `/api/skillhub/publications/commit/entries/${entryRequestId}/repair-task`,
      undefined, { timeoutMs: 7000, ...options });
  },
  admitSkillHubPublicationRepairTask: (entryRequestId, topicId, options = {}) => {
    if (typeof entryRequestId !== 'string' || !/^pubentry_[a-f0-9]{32}$/.test(entryRequestId)
      || typeof topicId !== 'string' || !/^grp_[1-9][0-9]{0,18}$/.test(topicId)
      || BigInt(topicId.slice(4)) > 9223372036854775807n) {
      return Promise.reject(new Error('发布修复对话标识无效。'));
    }
    // Admission fetches a trusted Cloud report under a 55-second server budget.
    // Do not cut it off with the read-only seven-second timeout or replay it.
    return request('POST', `/api/skillhub/publications/commit/entries/${entryRequestId}/repair-task`,
      { schemaVersion: 1, topicId }, { timeoutMs: 60000, ...options });
  },
  getSkillHubPublicationDescriptionDraft: (entryRequestId, options = {}) => {
    if (typeof entryRequestId !== 'string' || !/^pubentry_[a-f0-9]{32}$/.test(entryRequestId)) {
      return Promise.reject(new Error('发布记录标识无效。'));
    }
    return request('GET', `/api/skillhub/publications/commit/entries/${entryRequestId}/repair-description`,
      undefined, { timeoutMs: 7000, ...options });
  },
  confirmSkillHubPublicationDescriptionDraft: (entryRequestId, confirmationKey, options = {}) => {
    if (typeof entryRequestId !== 'string' || !/^pubentry_[a-f0-9]{32}$/.test(entryRequestId)
      || typeof confirmationKey !== 'string' || !/^[a-f0-9]{64}$/.test(confirmationKey)) {
      return Promise.reject(new Error('发布草稿确认标识无效。'));
    }
    return request('POST', `/api/skillhub/publications/commit/entries/${entryRequestId}/repair-description`,
      { schemaVersion: 1, confirmationKey }, { timeoutMs: 7000, ...options });
  },
  getSkillHubPublicationDescriptionReleaseHistory: (entryRequestId, options = {}) => {
    if (!/^pubentry_[a-f0-9]{32}$/.test(entryRequestId || '')) {
      return Promise.reject(new Error('发布记录标识无效。'));
    }
    return request('GET', `/api/skillhub/publications/entries/${entryRequestId}/description-release-history`,
      undefined, { timeoutMs: 7000, ...options });
  },
  planSkillHubPublicationCommit: (entryRequestId, confirmVersionPublish, options = {}) => request(
    'POST',
    `/api/skillhub/publications/commit/entries/${encodeURIComponent(entryRequestId)}/plan`,
    { schemaVersion: 1, confirmVersionPublish: confirmVersionPublish === true },
    options,
  ),
  confirmSkillHubPublicationCommit: (entryRequestId, confirmationKey, options = {}) => request(
    'POST',
    `/api/skillhub/publications/commit/entries/${encodeURIComponent(entryRequestId)}/confirm`,
    { schemaVersion: 1, confirmationKey: String(confirmationKey || '') },
    options,
  ),
  getSkillHubPublicationCommitStatus: (entryRequestId, options = {}) => request(
    'GET',
    `/api/skillhub/publications/commit/entries/${encodeURIComponent(entryRequestId)}/status`,
    undefined,
    options,
  ),
  getBotFriends: (uid) => request('GET', `/api/bots/friends?uid=${uid}`),
  removeBotFriend: (uid, userId) => request('DELETE', `/api/bots/friends?uid=${uid}&user_id=${userId}`),
  acceptFriendAsBot: async (apiKey, userId) => {
    const res = await fetchWithRequestError(`${API_BASE}/api/friends/accept`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `ApiKey ${apiKey}`,
      },
      body: JSON.stringify({ user_id: userId }),
      timeoutMs: DIRECT_REQUEST_TIMEOUT_MS,
    });
    let data = {};
    try {
      data = await res.json();
    } catch (cause) {
      if (res.ok) throw cause;
    }
    if (!res.ok) {
      const error = new Error(responseErrorMessage(res.status, data.error || 'Request failed'));
      error.status = res.status;
      error.data = data;
      throw error;
    }
    return data;
  },
  uploadFile: async (file, type = 'file') => {
    return uploadRawFile(`/api/upload?type=${type}&${RAW_UPLOAD_QUERY}`, file, { authToken: getToken() });
  },
  upsertFileVersionBinding: async (binding) => {
    try {
      return await request('POST', '/api/files/version-bindings', binding);
    } catch (error) {
      // A 404 means the deployed backend predates this route. Callers must be able to tell
      // that apart from a real failure, otherwise the UI keeps telling the user to retry
      // something that cannot succeed until the backend ships.
      if (error?.status === 404) {
        const unsupported = new Error('服务器尚未提供版本记录接口');
        unsupported.code = 'office-version-unsupported';
        throw unsupported;
      }
      throw error;
    }
  },
  getFileVersionBinding: async (source, options = {}) => {
    const topicID = String(source?.topic_id || '').trim();
    const messageID = Number(source?.source_message_id || 0);
    const attachmentIndex = Number(source?.source_attachment_index ?? -1);
    const query = new URLSearchParams({
      topic_id: topicID,
      source_message_id: String(messageID),
      source_attachment_index: String(attachmentIndex),
    });
    try {
      return await request('GET', `/api/files/version-bindings?${query.toString()}`, undefined, options);
    } catch (error) {
      if (error?.status === 404) return null;
      throw error;
    }
  },
  createMobileUploadSession: async (topic) => request('POST', '/api/mobile-upload/sessions', { topic }),
  getMobileUploadSession: async (sessionId) => request('GET', `/api/mobile-upload/sessions/${encodeURIComponent(sessionId)}`),
  uploadMobileSessionFile: (sessionId, file, type = 'file') => uploadRawFile(
    `/api/mobile-upload/sessions/${encodeURIComponent(sessionId)}/files?type=${type}&${RAW_UPLOAD_QUERY}`,
    file,
  ),
  uploadFeedbackImage: (file) => api.uploadFile(file, 'feedback'),
  submitFeedback: (data) => request('POST', '/api/feedback', data),
  getCloudArtifacts: (agentUid, status = 'active', options = {}) =>
    request(
      'GET',
      `/api/agents/${encodeURIComponent(agentUid)}/artifacts?status=${encodeURIComponent(status)}`,
      undefined,
      options,
    ),
  openPersonalWorkbench: (initial, options) => request('POST', '/api/artifacts/personal-workbench/open', { initial }, options),
  savePersonalWorkbench: (id, change) => request('PUT', `/api/artifacts/personal-workbench/${encodeURIComponent(id)}`, change, { timeoutMs: 12000 }),
  // The application catalogue is owner-scoped: without an agent window the
  // platform answers with the caller's whole list, the same in every
  // conversation.
  //
  // `agentCatalog` asks for the conversation's sidebar view instead: the
  // applications that this Agent published. The entry still belongs to the
  // person behind the Agent, so the two lists differ only in which entries they
  // select, and a private entry stays visible to its owner.
  //
  // `agentWindow` asks for one person's catalogue instead. The Applications page
  // groups cards by publisher and lists friends' Agents too, and an app_open or
  // a message card in somebody else's conversation names that person's
  // application: those callers must not be answered with the caller's own list.
  // The platform narrows the window to an accepted friend and hides that
  // person's private entries, so asking for it is not a way to read another
  // account's private catalogue.
  //
  // The development public catalogue is a different list: it is the gateway's
  // global public one, fetched without platform identity, so without an agent it
  // would show every public application in every bot's sidebar. It stays
  // narrowed to the conversation's bot, as it was before ownership moved.
  listArtifactApps: async (agentUid, options = {}) => {
    const agent = String(agentUid ?? '').trim();
    const numeric = /^[0-9]+$/.test(agent);
    const devQuery = numeric ? `?agent=${encodeURIComponent(agent)}` : '';
    const windowQuery = numeric && options.agentWindow === true ? devQuery : '';
    const catalogQuery = numeric && options.agentCatalog === true ? `publisher=${encodeURIComponent(agent)}` : '';
    // `names=1` asks the platform to label each application with the Agent that
    // published it and the person who asked for it. Each distinct uid costs a
    // user lookup, so only the catalogue that shows the labels asks for them.
    const nameQuery = options.names === true ? 'names=1' : '';
    const platformQuery = [catalogQuery || windowQuery.replace(/^\?/, ''), nameQuery].filter(Boolean).join('&');
    const publicCatalog = async () => {
      // The caller renders other data alongside this list, so a gateway that
      // accepts the connection and then never answers must not hold that render
      // open. Bound it, and accept the caller's signal so a superseded request
      // stops waiting. A bare fetch has neither.
      const response = await fetchWithRequestError(`${DEV_ARTIFACT_GATEWAY_BASE}/api/apps${devQuery}`, {
        credentials: 'omit',
        signal: options.signal,
        timeoutMs: ARTIFACT_GATEWAY_TIMEOUT_MS,
      });
      if (!response.ok) throw new Error('artifact_gateway_unavailable');
      const result = await response.json();
      // The development gateway filters by publisher, even for an owner window.
      return { ...result, ...(options.agentWindow ? { agentScoped: true } : {}),
        apps: (result.apps || []).map((app) => ({ ...app, can_manage: false })) };
    };
    // Explicit local compatibility mode while the management backend is being
    // rolled out. Production always uses the authenticated platform catalog.
    if (import.meta.env.DEV && import.meta.env.VITE_ARTIFACT_APPS_CATALOG === 'public') {
      return publicCatalog();
    }
    try {
      // `request` defaults to no timeout, which is too long for a list that only
      // decorates the artifact registry. The bound has to exceed the gateway's own
      // probe budget (4s, plus 3s per probe) or the client gives up on requests the
      // server is still working on — a cold list measures ~3.03s.
      return await request('GET', `/api/artifacts/apps${platformQuery ? `?${platformQuery}` : ''}`, undefined, {
        signal: options.signal,
        timeoutMs: ARTIFACT_GATEWAY_TIMEOUT_MS,
      });
    } catch (error) {
      // Older development backends can still browse the public catalog. Never
      // infer management rights or bypass an authentication/permission failure.
      if (!import.meta.env.DEV || error.data?.error === 'agent_forbidden' || ![404, 405, 501].includes(error.status)) throw error;
      return publicCatalog();
    }
  },
  listArtifactV2Apps: async (options = {}) => (
    request('GET', options.minePublic ? '/api/v1/artifact-v2/apps?mine=true&visibility=public' : '/api/v1/artifact-v2/apps', undefined, {
      signal: options.signal,
      timeoutMs: 8000,
    })
  ),
  getArtifactV2GrantContext: async (appId, options = {}) => (
    request('GET', `/api/v1/artifact-v2/apps/${encodeURIComponent(appId)}/grant-context`, undefined, {
      signal: options.signal,
      timeoutMs: 8000,
    })
  ),
  putArtifactV2Grant: async (appId, body, options = {}) => (
    request('PUT', `/api/v1/artifact-v2/apps/${encodeURIComponent(appId)}/grant`, body, {
      signal: options.signal,
      timeoutMs: 8000,
    })
  ),
  patchArtifactV2Grant: async (appId, grantId, body, options = {}) => (
    request('PATCH', `/api/v1/artifact-v2/apps/${encodeURIComponent(appId)}/grant/${encodeURIComponent(grantId)}`, body, {
      signal: options.signal,
      timeoutMs: 8000,
    })
  ),
  deleteArtifactV2Grant: async (appId, grantId, options = {}) => (
    request('DELETE', `/api/v1/artifact-v2/apps/${encodeURIComponent(appId)}/grant/${encodeURIComponent(grantId)}`, undefined, {
      signal: options.signal,
      timeoutMs: 8000,
    })
  ),
  requestArtifactV2OpenBinding: async (appId, topicId, options = {}) => {
    const token = getToken();
    const revision = getAuthRevision();
    const issued = await request(
      'POST',
      `/api/v1/artifact-v2/apps/${encodeURIComponent(appId)}/open-binding`,
      { topic_id: topicId },
      {
        signal: options.signal,
        timeoutMs: 8000,
      },
    );
    const openRef = typeof issued?.open_ref === 'string' ? issued.open_ref.trim() : '';
    trackArtifactOpenBinding(openRef, issued?.expires_at, token, revision);
    return issued;
  },
  updateArtifactApp: (id, metadata) =>
    request('PATCH', `/api/artifacts/apps/${encodeURIComponent(id)}`, metadata),
  getArtifactAnnotationAccess: (id) =>
    request('GET', `/api/artifacts/annotation-access?app=${encodeURIComponent(id)}`),
  setArtifactAnnotationAccess: (id, friendUID, granted) =>
    request('PUT', `/api/artifacts/annotation-access?app=${encodeURIComponent(id)}`, {
      friend_uid: friendUID, granted,
    }),
  setArtifactAnnotationMode: (id, mode) =>
    request('PUT', `/api/artifacts/annotation-access?app=${encodeURIComponent(id)}`, { mode }, { timeoutMs: 15000 }),
  // Ask the platform for a one-time Artifact code. Opening the returned
  // launch_url makes the gateway set its session cookie on the way in, so the
  // application can recognise the viewer (and the conversation it came from).
  // Without it the application can only ever see a guest: the platform's login
  // state lives in storage on the platform origin and is unreadable from the
  // application's origin. Callers fall back to the plain URL when this fails.
  requestArtifactLaunch: async ({ app, topic_id, annotation_review }) => {
    const token = getToken();
    const revision = getAuthRevision();
    const payload = { app };
    if (topic_id) payload.topic_id = topic_id;
    if (annotation_review) payload.annotation_review = true;
    const launch = await request('POST', '/api/artifacts/launch', payload, { timeoutMs: ARTIFACT_LAUNCH_TIMEOUT_MS });
    const binding = normalizeArtifactOpenBinding(launch?.open_binding);
    if (binding) {
      trackArtifactOpenBinding(binding.open_ref, binding.expires_at, token, revision);
    }
    return launch;
  },
  getArtifactReviewAccess: (id, options) =>
    request('GET', `/api/artifacts/annotation-access/${encodeURIComponent(id)}`, undefined, options),
  getArtifactAnnotationMembers: (id, options) =>
    request('GET', `/api/artifacts/annotation-access/${encodeURIComponent(id)}/members`, undefined, options),
  getArtifactAnnotationConversation: (id, options) =>
    request('GET', `/api/artifacts/annotation-access/${encodeURIComponent(id)}/conversation`, undefined, options),
  changeArtifactAnnotationAccess: (id, body) =>
    request('POST', `/api/artifacts/annotation-access/${encodeURIComponent(id)}`, body, { timeoutMs: 15000 }),
  sendArtifactAnnotations: async (payload) => {
    try {
      return await request('POST', '/api/artifacts/annotations', payload, { timeoutMs: 20000 });
    } catch (error) {
      if ((error?.data?.code || error?.data?.error) === 'artifact_annotation_permission_required') {
        error.message = '批注需要 Agent 所有者授权。';
      }
      if (['artifact_open_binding_invalid', 'artifact_open_binding_mismatch'].includes(error?.data?.code)
        || ['artifact_open_binding_invalid', 'artifact_open_binding_mismatch'].includes(error?.data?.error)) {
        error.message = '应用会话绑定无效、已过期或权限已变化，请在原会话重新打开应用并重新标注';
      }
      if (error?.data?.code === 'artifact_annotation_approval_required') error.message = '当前批注权限已失效。';
      throw error;
    }
  },
  revokeArtifactOpenBinding,
  openFileAnnotationBinding: async (source) => {
    const token = getToken();
    const revision = getAuthRevision();
    const binding = await request('POST', '/api/files/open-bindings', {
      topic_id: source?.topic_id,
      message_id: source?.message_id,
      attachment_index: source?.attachment_index,
    });
    const valid = binding?.contract_version === 'catsco.file-open-binding.v1'
      && typeof binding.open_ref === 'string' && /^fob_[A-Za-z0-9_-]{43}$/.test(binding.open_ref)
      && binding.topic_id === source?.topic_id
      && binding.source?.topic_id === source?.topic_id
      && binding.source?.message_id === source?.message_id
      && binding.source?.attachment_index === source?.attachment_index
      && typeof binding.source?.name === 'string'
      && typeof binding.source?.url === 'string'
      && /^[a-f0-9]{64}$/.test(binding.source?.version || '')
      && Number.isFinite(Date.parse(binding.expires_at)) && Date.parse(binding.expires_at) > Date.now();
    if (!valid) throw new Error('文件会话绑定无效，请在原会话重新打开文件');
    fileOpenBindings.set(binding.open_ref, { token, revision, expiresAt: Date.parse(binding.expires_at) });
    pruneOpenBindings(fileOpenBindings, revokeFileAnnotationBinding);
    if (!isCurrentAuthSession(token, revision)) {
      void revokeFileAnnotationBinding(binding.open_ref).catch(() => {});
      throw new Error('登录状态已变化，请重新打开文件');
    }
    return binding;
  },
  sendFileAnnotations: async (payload) => {
    try {
      return await request('POST', '/api/files/annotations', payload);
    } catch (error) {
      if (/^file_(open_binding|source)/.test(error?.data?.code || error?.data?.error || '')) {
        error.message = '文件绑定已过期、原附件已变化或权限已变化，请在原会话重新打开文件';
      }
      throw error;
    }
  },
  revokeFileAnnotationBinding,
  uploadImage: (file) => api.uploadFile(file, 'image'),
  publishCloudArtifact: (agentUid, artifact) =>
    request('POST', `/api/agents/${encodeURIComponent(agentUid)}/artifacts`, artifact),
  getWorkbenchFiles: ({ beforeId, beforeCreatedAt, signal, timeoutMs }) => {
    const params = new URLSearchParams({ limit: '100' });
    if (beforeId && beforeCreatedAt) {
      params.set('before_id', String(beforeId));
      params.set('before_created_at', beforeCreatedAt);
    }
    return request('GET', '/api/workbench/files?' + params, undefined, { signal, timeoutMs });
  },
  getTopicFiles: (topicId, { beforeId = 0, beforeCreatedAt = '', limit = 40, signal, timeoutMs } = {}) => {
    const params = new URLSearchParams();
    params.set('limit', String(limit));
    if (beforeId > 0) params.set('before_id', String(beforeId));
    if (beforeCreatedAt) params.set('before_created_at', String(beforeCreatedAt));
    return request('GET', `/api/topics/${encodeURIComponent(topicId)}/files?${params.toString()}`, undefined, { signal, timeoutMs });
  },
  getAgentFiles: (agentUid, { topicId, beforeId = 0, beforeCreatedAt = '', limit = 40 } = {}) => {
    const params = new URLSearchParams();
    params.set('topic_id', String(topicId || ''));
    params.set('limit', String(limit));
    if (beforeId > 0) params.set('before_id', String(beforeId));
    if (beforeCreatedAt) params.set('before_created_at', String(beforeCreatedAt));
    return request('GET', `/api/agents/${encodeURIComponent(agentUid)}/files?${params.toString()}`);
  },
  deleteCloudArtifact: (agentUid, artifactId) =>
    request('DELETE', `/api/agents/${encodeURIComponent(agentUid)}/artifacts/${encodeURIComponent(artifactId)}`),
  restoreCloudArtifact: (agentUid, artifactId) =>
    request('POST', `/api/agents/${encodeURIComponent(agentUid)}/artifacts/${encodeURIComponent(artifactId)}/restore`, {}),
  getCloudArtifactTags: (agentUid) =>
    request('GET', `/api/agents/${encodeURIComponent(agentUid)}/artifacts/tags`),
  setCloudArtifactTags: (agentUid, artifactId, tags) =>
    request('PUT', `/api/agents/${encodeURIComponent(agentUid)}/artifacts/${encodeURIComponent(artifactId)}/tags`, { tags }),
  deleteCloudArtifactTag: (agentUid, artifactId, tag) =>
    request('DELETE', `/api/agents/${encodeURIComponent(agentUid)}/artifacts/${encodeURIComponent(artifactId)}/tags/${encodeURIComponent(tag)}`),
  deleteCloudArtifactTagEverywhere: (agentUid, tag) =>
    request('DELETE', `/api/agents/${encodeURIComponent(agentUid)}/artifacts/tags/${encodeURIComponent(tag)}`),
  renameCloudArtifactTag: (agentUid, tag, nextTag) =>
    request('PUT', `/api/agents/${encodeURIComponent(agentUid)}/artifacts/tags/${encodeURIComponent(tag)}`, { tag: nextTag }),
  wsSendArtifactWebMcp,
};

function encodeSkillHubID(skillId) {
  return String(skillId || '')
    .split('/')
    .filter(Boolean)
    .map((part) => encodeURIComponent(part))
    .join('/');
}

// --- WebSocket ---

let _msgIdCounter = 0;
function nextMsgId() {
  return String(++_msgIdCounter);
}

function reconnectDelay(attempt) {
  const index = Math.max(0, Math.min(attempt - 1, WS_RECONNECT_DELAYS.length - 1));
  return WS_RECONNECT_DELAYS[index];
}

export function connectWS(onMessage, { force = false, authToken = '', authQueryName = 'token' } = {}) {
  if (authToken) { wsAuthToken = authToken; wsAuthQueryName = authQueryName; }
  const sessionToken = wsAuthToken || getToken();
  if (!sessionToken) return false;
  if (isTokenExpired()) {
    onMessage({ _type: 'ws_auth_expired' });
    return false;
  }
  if (!force && wsConn && (
    wsConn.readyState === WebSocket.OPEN || wsConn.readyState === WebSocket.CONNECTING
  )) {
    return false;
  }

  if (wsReconnectTimer) {
    clearTimeout(wsReconnectTimer);
    wsReconnectTimer = null;
  }
  if (wsConnectTimer) {
    clearTimeout(wsConnectTimer);
    wsConnectTimer = null;
  }
  if (wsStableTimer) {
    clearTimeout(wsStableTimer);
    wsStableTimer = null;
  }
  const generation = ++wsGeneration;
  if (wsConn) {
    const staleConn = wsConn;
    wsConn = null;
    const closeMessage = { _type: 'ws_close', attempt: wsReconnectAttempt, retryInMs: 0 };
    onMessage(closeMessage);
    msgHandlers.forEach((handler) => handler(closeMessage));
    staleConn.onopen = null;
    staleConn.onclose = null;
    staleConn.onerror = null;
    staleConn.onmessage = null;
    staleConn.close();
  }
  wsConnected = false;
  wsArtifactPreviewSession = null;
  const url = `${WS_URL}?${encodeURIComponent(wsAuthQueryName)}=${encodeURIComponent(sessionToken)}`;
  const conn = new WebSocket(url);
  wsConn = conn;
  const isCurrent = () => wsConn === conn && wsGeneration === generation;

  onMessage({ _type: 'ws_connecting', attempt: wsReconnectAttempt });

  wsConnectTimer = setTimeout(() => {
    if (!isCurrent() || conn.readyState !== WebSocket.CONNECTING) return;
    wsConnectTimer = null;
    wsConn = null;
    conn.onopen = null;
    conn.onclose = null;
    conn.onerror = null;
    conn.onmessage = null;
    conn.close();
    wsConnected = false;
    wsReconnectAttempt += 1;
    const retryInMs = reconnectDelay(wsReconnectAttempt);
    onMessage({ _type: 'ws_close', attempt: wsReconnectAttempt, retryInMs });
    if (isBrowserOnline()) {
      wsReconnectTimer = setTimeout(() => {
        if (wsGeneration === generation) connectWS(onMessage);
      }, retryInMs);
    }
  }, WS_CONNECT_TIMEOUT_MS);

  conn.onopen = () => {
    if (!isCurrent()) {
      conn.close();
      return;
    }
    if (wsConnectTimer) {
      clearTimeout(wsConnectTimer);
      wsConnectTimer = null;
    }
    console.log('WebSocket connected');
    wsConnected = true;
    // Do not immediately reset the backoff. A socket which opens and drops
    // again right away is still an unstable connection and should not cause
    // a tight one-second reconnect loop. Reset after a stable open period.
    wsStableTimer = setTimeout(() => {
      if (isCurrent() && wsConnected) wsReconnectAttempt = 0;
      wsStableTimer = null;
    }, WS_STABLE_CONNECTION_MS);
    wsPageVisibility = currentPageVisibility();
    wsPageFocused = currentPageFocused();
    // Send handshake
    sendWS({ hi: {
      id: nextMsgId(),
      ver: '0.1.0',
      ...wsAttentionPayload(),
    } });
    // Request online status of friends
    sendWS({ get: { id: nextMsgId(), topic: 'me', what: 'online' } });
    // Request missed messages for all tracked topics
    Object.keys(topicLastSeq).forEach((tid) => {
      requestMissedMessages(tid);
    });
    const openMessage = { _type: 'ws_open' };
    onMessage(openMessage);
    msgHandlers.forEach((handler) => handler(openMessage));
  };

  conn.onclose = () => {
    if (!isCurrent()) return;
    if (wsConnectTimer) {
      clearTimeout(wsConnectTimer);
      wsConnectTimer = null;
    }
    if (wsStableTimer) {
      clearTimeout(wsStableTimer);
      wsStableTimer = null;
    }
    console.log('WebSocket disconnected');
    wsConnected = false;
    wsArtifactPreviewSession = null;
    wsConn = null;
    wsReconnectAttempt += 1;
    const retryInMs = reconnectDelay(wsReconnectAttempt);
    const closeMessage = { _type: 'ws_close', attempt: wsReconnectAttempt, retryInMs };
    onMessage(closeMessage);
    msgHandlers.forEach((handler) => handler(closeMessage));
    if (isTokenExpired()) {
      const authExpiredMessage = { _type: 'ws_auth_expired' };
      onMessage(authExpiredMessage);
      msgHandlers.forEach((handler) => handler(authExpiredMessage));
      return;
    }
    if ((wsAuthToken || getToken()) && isBrowserOnline()) {
      wsReconnectTimer = setTimeout(() => {
        if (wsGeneration === generation) {
          connectWS(onMessage);
        }
      }, retryInMs);
    }
  };

  conn.onerror = (err) => {
    if (!isCurrent()) return;
    console.error('WebSocket error:', err);
  };

  conn.onmessage = (evt) => {
    if (!isCurrent()) return;
    try {
      const msg = JSON.parse(evt.data);
      const previewSession = normalizeArtifactPreviewSession(
        msg?.ctrl?.params?.artifact_preview_session,
      );
      if (previewSession) wsArtifactPreviewSession = previewSession;
      onMessage(msg);
      msgHandlers.forEach((h) => h(msg));
    } catch (e) {
      console.error('WS parse error:', e);
    }
  };

  return true;
}

export function reconnectWS(onMessage) {
  return connectWS(onMessage, { force: true });
}

export function disconnectWS() {
  wsGeneration += 1;
  if (wsReconnectTimer) {
    clearTimeout(wsReconnectTimer);
    wsReconnectTimer = null;
  }
  if (wsConnectTimer) {
    clearTimeout(wsConnectTimer);
    wsConnectTimer = null;
  }
  if (wsStableTimer) {
    clearTimeout(wsStableTimer);
    wsStableTimer = null;
  }
  if (wsConn) {
    const staleConn = wsConn;
    wsConn = null;
    const closeMessage = { _type: 'ws_close', attempt: 0, retryInMs: 0 };
    msgHandlers.forEach((handler) => handler(closeMessage));
    staleConn.onopen = null;
    staleConn.onclose = null;
    staleConn.onerror = null;
    staleConn.onmessage = null;
    staleConn.close();
  }
  wsConnected = false;
  wsArtifactPreviewSession = null;
  wsReconnectAttempt = 0;
  wsAuthToken = '';
  wsAuthQueryName = 'token';
}

export function sendWS(msg) {
  if (wsConn && wsConn.readyState === WebSocket.OPEN) {
    wsConn.send(JSON.stringify(msg));
    return true;
  }
  return false;
}

export function requestSkillHubDeviceTool({
  deviceId,
  ownerUserId,
  toolName,
  payload,
  requestId: requestedRequestId = '',
  timeoutMs = 30_000,
}) {
  const requestId = String(requestedRequestId || '').trim()
    || globalThis.crypto?.randomUUID?.()
    || `skillhub-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
  const messageId = nextMsgId();
  const requestTimeoutMs = Math.max(1, Math.min(Number(timeoutMs) || 30_000, 120_000));
  const expiresAt = Date.now() + requestTimeoutMs;

  return new Promise((resolve, reject) => {
    let settled = false;
    let removeHandler = () => {};
    const finish = (callback) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      removeHandler();
      callback();
    };
    const timer = setTimeout(() => finish(() => {
      const error = new Error('等待本地 XiaoBa 响应超时，请确认设备在线并已更新到最新版本。');
      error.code = 'skillhub_device_timeout';
      reject(error);
    }), requestTimeoutMs);

    removeHandler = onWSMessage((message) => {
      if (message?._type === 'ws_close' || message?._type === 'ws_auth_expired') {
        finish(() => {
          const error = new Error('CatsCo 实时连接已断开，请等待重连后再试。');
          error.code = 'skillhub_websocket_disconnected';
          reject(error);
        });
        return;
      }
      if (message?.ctrl?.id === messageId && Number(message.ctrl.code || 0) >= 400) {
        finish(() => {
          const error = new Error(message.ctrl.text || 'CatsCo 拒绝了本地设备请求。');
          error.code = 'skillhub_device_request_rejected';
          error.status = Number(message.ctrl.code || 0);
          reject(error);
        });
        return;
      }
      const response = message?.thin_tool_rpc;
      if (!response || response.type !== 'result' || response.request_id !== requestId) return;
      finish(() => {
        if (response.error) {
          const error = new Error(response.error.message || response.error.code || '本地 XiaoBa 操作失败。');
          error.code = response.error.code || 'skillhub_device_error';
          reject(error);
          return;
        }
        resolve(response.result || {});
      });
    });

    const sent = sendWS({
      thin_tool_rpc: {
        id: messageId,
        type: 'request',
        request_id: requestId,
        target_owner_user_id: String(ownerUserId || ''),
        target_device_id: String(deviceId || ''),
        tool_name: String(toolName || ''),
        payload: payload && typeof payload === 'object' ? payload : {},
        expires_at: expiresAt,
      },
    });
    if (!sent) {
      finish(() => {
        const error = new Error('CatsCo 实时连接尚未建立，请稍后重试。');
        error.code = 'skillhub_websocket_unavailable';
        reject(error);
      });
    }
  });
}

export function sendWSPageVisibility(visibility = currentPageVisibility()) {
  wsPageVisibility = normalizePageVisibility(visibility);
  if (wsPageVisibility === 'hidden') wsPageFocused = false;
  sendWS({ note: { what: 'attention', ...wsAttentionPayload() } });
}

export function sendWSPageFocus(focused = currentPageFocused()) {
  wsPageFocused = Boolean(focused) && wsPageVisibility === 'visible';
  sendWS({ note: { what: 'attention', ...wsAttentionPayload() } });
}

export function sendWSActiveTopic(topic = '') {
  wsActiveTopic = String(topic || '').trim();
  sendWS({ note: { what: 'attention', ...wsAttentionPayload() } });
}

export async function setWSPushSubscriptionEndpoint(endpoint = '') {
  const subscriptionID = await pushSubscriptionIDForEndpoint(endpoint);
  wsPushSubscriptionID = subscriptionID;
  sendWS({ note: { what: 'attention', ...wsAttentionPayload() } });
  return subscriptionID;
}

// Send a chat message via WebSocket, with REST fallback
export async function wsSendMessage(topicId, content, replyTo, mentions = []) {
  if (wsConn && wsConn.readyState === WebSocket.OPEN) {
    const id = nextMsgId();
    const pub = { id, topic: topicId, content };
    if (replyTo) pub.reply_to = replyTo;
    if (Array.isArray(mentions) && mentions.length > 0) pub.mentions = mentions;
    sendWS({ pub });
    return id;
  }
  // Fallback to REST if WebSocket is not connected
  await api.sendMessage(topicId, content, replyTo, mentions);
  return null;
}

export async function wsSendTaskControl({ topic, source_uid: agentUid, run_id: runId }, action, {
  text, onAccepted, signal,
} = {}) {
  const stop = action === 'stop_task';
  const label = stop ? '停止' : '补充';
  const makeError = (message, code, fallback = false) => {
    const error = new Error(message);
    error.code = code;
    error.taskControlFallback = fallback;
    return error;
  };
  if (!wsConn || wsConn.readyState !== WebSocket.OPEN) {
    throw makeError(`实时连接已断开，请等待重连后再${label}。`, 'task_control_unavailable', true);
  }
  signal?.throwIfAborted();
  if (!stop && new TextEncoder().encode(text).length > 8192) {
    throw makeError('补充内容过长，请缩短后重试。', 'task_control_invalid', true);
  }
  const id = nextMsgId();
  const requestId = `task-${Date.now()}-${id}-${Math.random().toString(36).slice(2, 10)}`;
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      removeHandler();
      signal?.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve(result);
    };
    const abort = () => finish(signal.reason);
    const startTimeout = (timeout, error) => {
      clearTimeout(timer);
      timer = setTimeout(() => finish(error instanceof Error ? error : makeError(error, 'task_control_unconfirmed', false)), timeout);
    };
    const removeHandler = onWSMessage((message) => {
      if (message?._type === 'ws_close' || message?._type === 'ws_auth_expired') {
        finish(makeError(`实时连接已断开，尚未确认${label}结果。`, 'task_control_unconfirmed', false));
        return;
      }
      const ctrl = message?.ctrl;
      if (ctrl?.id === id) {
        if (ctrl.code === 202 && ctrl.params?.task_control === 'task-control.v1' && ctrl.params?.stream_id === requestId) {
          if (stop && ctrl.params.stop_transport === 'stream_cancel') {
            startTimeout(30_000, makeError('停止请求已转发，尚未确认 Agent 已停止。', 'task_control_unconfirmed', false));
          }
          return;
        }
        const reason = {
          403: `当前账号无权${label}此任务。`,
          409: '该轮任务已结束或已切换。',
          429: '操作过于频繁，请稍后再试。',
          501: 'Agent 版本暂不支持此操作，请升级 Agent。',
          503: 'Agent 连接或任务状态暂不可用，请稍后再试。',
        }[ctrl.code];
        const code = {
          403: 'task_control_forbidden',
          409: 'task_control_inactive',
          429: 'task_control_rate_limited',
          501: 'task_control_unsupported',
          503: 'task_control_unavailable',
        }[ctrl.code] || 'task_control_dispatch_failed';
        finish(makeError(reason || (ctrl.code === 200
          ? '服务端版本暂不支持此操作。' : `${label}请求未能送达。`), code, true));
        return;
      }
      const data = message?.data;
      const metadata = data?.metadata;
      if (data?.topic === topic && Number(String(data.from).replace(/^usr/, '')) === Number(agentUid)
        && metadata?.stream_event === 'task_control' && metadata.control === 'task_control_result'
        && metadata.stream_id === requestId && metadata.run_id === runId) {
        switch (metadata.result) {
          case 'accepted':
            onAccepted?.();
            startTimeout(stop ? 30_000 : 300_000, makeError(stop
              ? 'Agent 已收到停止请求，尚未确认退出。可以稍后重试。'
              : '尚未确认 Agent 已消费补充，草稿已保留。', 'task_control_unconfirmed', false));
            break;
          case 'consumed':
            if (!stop) finish(null, 'consumed');
            break;
          case 'expired':
            finish(makeError('该轮任务已结束或正在停止。', 'task_control_expired', true));
            break;
          case 'rejected':
            finish(makeError(`Agent 未接受本次${label}请求，请确认该轮任务仍在执行。`, 'task_control_rejected', true));
            break;
          default:
            break;
        }
      }
      const task = message?.task_status || ctrl?.params?.task_status;
      if (stop && task?.topic_id === topic && task.run_id === runId && Number(task.source_uid) === Number(agentUid)
        && ['completed', 'failed', 'cancelled', 'stale'].includes(task.state)) {
        if (task.state === 'stale') finish(makeError('任务状态已失效，尚未确认 Agent 已停止。', 'task_control_unconfirmed', false));
        else finish(null, task.state);
      }
    });
    signal?.addEventListener('abort', abort, { once: true });
    startTimeout(10_000, makeError(`尚未收到 Agent 的${label}确认，请检查连接和任务状态。`, 'task_control_unconfirmed', false));
    try {
      if (!sendWS({ pub: {
        id, topic, type: 'stream_delta', content: '',
        metadata: {
          stream_id: requestId, run_id: runId, target_bot_uid: agentUid, control: action,
          ...(stop ? {} : { followup_text: text }),
        },
      } })) finish(makeError(`实时连接已断开，${label}请求未发送。`, 'task_control_not_sent', true));
    } catch {
      finish(makeError(`${label}请求发送失败，请等待连接恢复后重试。`, 'task_control_not_sent', true));
    }
  });
}

// Send typing indicator
export function wsSendTyping(topicId) {
  sendWS({ note: { topic: topicId, what: 'kp' } });
}

// Send read receipt
export function wsSendRead(topicId, seqId) {
  sendWS({ note: { topic: topicId, what: 'read', seq: seqId } });
}

export function wsSendArtifactResultReceipt(receipt) {
  return sendWS({ artifact_result: receipt });
}

export function wsSendArtifactWebMcp(payload) {
  return sendWS({ artifact_webmcp: payload });
}

export function onWSMessage(handler) {
  msgHandlers.push(handler);
  return () => {
    msgHandlers = msgHandlers.filter((h) => h !== handler);
  };
}
