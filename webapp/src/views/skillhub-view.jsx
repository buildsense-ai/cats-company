import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { canQueueSkill, createSkillInstallQueue } from '../utils/skillhub-install-queue';
import { api, getAuthRevision, getToken, isCurrentAuthSession, requestSkillHubDeviceTool } from '../api';
import { useFeedback } from '../components/feedback-system';
import {
  describeInstalledCapability,
  findSameNameInstalledCapability,
  formatSkillHubVersion,
  hasCompleteSkillHubReference,
  isPrivateSkillHubReference,
  normalizeLocalSkillHubSkills,
  normalizeSkillHubSkills,
  resolveSkillHubEntry,
  resolveSkillHubUpdateStatus,
} from '../utils/skillhub-entry';
import { normalizeOwnedBots } from '../utils/owned-bots';
import { getStorage } from '../utils/storage-access';
import SkillHubContent from './skillhub-content';
import { MarketplaceProvider } from './skillhub-marketplace-state';
import { skillSourceQuery } from './skillhub-presentation';
import { readSkillAdditionTimes, recordSkillAdditions } from '../utils/skillhub-addition-order';
import { normalizePublicationReport, publicationReportStorageKey, readPublicationReportHint, writePublicationReportHint } from '../utils/skillhub-publication-report';
import '../css/skillhub-view.css';
import '../css/qingjian-skill-market.css';

export {
  hasCompleteSkillHubReference,
  normalizeSkillHubSkills,
  resolveSkillHubEntry,
} from '../utils/skillhub-entry';

const SKILLHUB_DEVICE_TOOLS = {
  workspace: 'skillhub.localWorkspace.get',
  applyDefinition: 'skillhub.localWorkspace.applyDefinition',
  syncWorkspace: 'skillhub.localWorkspace.syncToAgent',
  publicationCreateEntry: 'skillhub.publication.createEntry.v2',
  share: 'skillhub.localSkill.share',
  finalize: 'skillhub.localSkill.finalize',
  delete: 'skillhub.localSkill.delete',
  switchBot: 'skillhub.localBot.switch',
};
const SKILLHUB_WORKSPACE_PAGINATION_CAPABILITY = 'skillhub.localWorkspace.pagination.v1';

// Deletion remains an explicitly negotiated, newer capability. A desktop
// Runtime may switch among the owner's Bots; a server Runtime is permanently
// bound to the authenticated Bot that registered it.
const SKILLHUB_WORKSPACE_CAPABILITIES = [
  SKILLHUB_DEVICE_TOOLS.workspace,
  SKILLHUB_WORKSPACE_PAGINATION_CAPABILITY,
  SKILLHUB_DEVICE_TOOLS.share,
  SKILLHUB_DEVICE_TOOLS.finalize,
];
const SKILLHUB_DESKTOP_CAPABILITIES = [
  ...SKILLHUB_WORKSPACE_CAPABILITIES,
  SKILLHUB_DEVICE_TOOLS.switchBot,
];
const SKILLHUB_DEVICE_SCHEMAS = {
  [SKILLHUB_DEVICE_TOOLS.workspace]: 'xiaoba.skillhub.local_workspace.v1',
  [SKILLHUB_DEVICE_TOOLS.applyDefinition]: 'xiaoba.skillhub.local_workspace.apply_definition.v1',
  [SKILLHUB_DEVICE_TOOLS.syncWorkspace]: 'xiaoba.skillhub.workspace_sync.v1',
  [SKILLHUB_DEVICE_TOOLS.share]: 'xiaoba.skillhub.local_share.v1',
  [SKILLHUB_DEVICE_TOOLS.finalize]: 'xiaoba.skillhub.local_finalize.v1',
  [SKILLHUB_DEVICE_TOOLS.delete]: 'xiaoba.skillhub.local_delete.v1',
  [SKILLHUB_DEVICE_TOOLS.switchBot]: 'xiaoba.skillhub.bot_switch.v1',
};

const SKILLHUB_SELECTED_BOT_STORAGE_PREFIX = 'catsco.skillhub.selectedBot';
const SKILLHUB_SWITCH_RETRY_ATTEMPTS = 40;
const SKILLHUB_SWITCH_TIMEOUT_MS = 60_000;
const SKILLHUB_SWITCH_INITIAL_DELAY_MS = 2_000;
const SKILLHUB_SWITCH_RETRY_DELAY_MS = 1_500;
const SKILLHUB_DEVICE_LIST_TIMEOUT_MS = 5_000;
const SKILLHUB_WORKSPACE_TIMEOUT_MS = 8_000;
const SKILLHUB_APPLY_DEFINITION_TIMEOUT_MS = 120_000;
// Keep each thin-tool response comfortably below CatsCo's 64 KiB WebSocket
// message limit. Older Runtime versions honor this item limit even though they
// do not yet apply their own serialized-byte budget.
const SKILLHUB_WORKSPACE_PAGE_SIZE = 10;
const SKILLHUB_WORKSPACE_MAX_PAGES = 1_000;
// Runtimes predating workspace pagination returned at most 200 Skills and
// ignored the new paging arguments. Only that historical ceiling is evidence
// that a legacy response may have been cut off; 10 items can be a complete
// legacy workspace even though current clients request pages of 10.
const SKILLHUB_LEGACY_WORKSPACE_MAX_SKILLS = 200;
const SKILLHUB_WORKSPACE_REVISION_PATTERN = /^[0-9a-f]{64}$/;
const RETRYABLE_SKILLHUB_SWITCH_ERRORS = new Set([
  'BOT_NOT_ACTIVE',
  'REQUEST_EXPIRED',
  'SHUTTING_DOWN',
  'device_rpc_timeout',
  'skillhub_device_timeout',
  'skillhub_websocket_disconnected',
  'skillhub_websocket_unavailable',
  'target_device_unavailable',
]);
const RETRYABLE_SKILLHUB_DEVICE_LIST_ERRORS = new Set([
  'NETWORK_ERROR',
  'REQUEST_TIMEOUT',
]);
const RETRYABLE_SKILLHUB_DEVICE_LIST_STATUSES = new Set([500, 502, 503, 504]);

const wait = (delayMs) => new Promise((resolve) => setTimeout(resolve, delayMs));

function newSkillHubPublicationRequestID() {
  const suffix = globalThis.crypto?.randomUUID?.()
    || `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
  return `pubreq_${String(suffix).replace(/[^A-Za-z0-9_-]/g, '')}`.slice(0, 128);
}

function publicationRequestStorageKey(userUID, deviceID, botUID, localSkillID) {
  const scope = [userUID, deviceID, botUID, localSkillID].map((value) => encodeURIComponent(String(value || '').trim()));
  return `catsco.skillhub.publication.request.${scope.join('.')}`;
}

function readStoredPublicationRequest(key) {
  try {
    const raw = String(window.sessionStorage?.getItem(key) || '').trim();
    if (!raw) return null;
    const value = JSON.parse(raw);
    if (!value || typeof value !== 'object'
      || !/^pubreq_[A-Za-z0-9_-]{1,120}$/.test(String(value.requestId || ''))
      || !/^[0-9a-f]{64}$/.test(String(value.sourceGeneration || ''))) {
      return null;
    }
    return {
      requestId: String(value.requestId),
      sourceGeneration: String(value.sourceGeneration).toLowerCase(),
    };
  } catch {
    return null;
  }
}

function writeStoredPublicationRequest(key, value) {
  try {
    if (value?.requestId && value?.sourceGeneration) {
      window.sessionStorage?.setItem(key, JSON.stringify({
        requestId: String(value.requestId),
        sourceGeneration: String(value.sourceGeneration).toLowerCase(),
      }));
    }
    else window.sessionStorage?.removeItem(key);
  } catch {
    // Session storage is only a lost-reply recovery hint; admission remains
    // durable even when storage is unavailable or blocked by the browser.
  }
}

function clearStoredPublicationRequest(key, requestId) {
  // An older observer must not remove the hint for a newer user action.
  if (readStoredPublicationRequest(key)?.requestId === requestId) {
    writeStoredPublicationRequest(key, null);
  }
}

function readRecoveredPublicationEntry(response, botUID) {
  const entry = response?.entry;
  if (response?.schemaVersion !== 1
    || !/^pubentry_[a-f0-9]{32}$/.test(String(entry?.entryRequestId || ''))
    || String(entry?.botUid || '') !== String(botUID)
    || entry?.entrypoint !== 'workspace'
    || !['waiting_runtime', 'cancelled'].includes(entry?.state)) {
    throw new Error('SkillHub 没有返回有效的持久发布恢复结果，请刷新后重试。');
  }
  return entry;
}

export function shouldUseDurablePublicationUI(capabilities) {
  return capabilities?.workspaceDurableCreateEnabled === true
    && capabilities?.workspaceDurablePublishUiEnabled === true;
}

export function shouldUseDurablePublicationCommitUI(capabilities) {
  return shouldUseDurablePublicationUI(capabilities)
    && capabilities?.workspaceDurableHumanCommitEnabled === true;
}

export function skillHubPublicationErrorCode(error) {
  return String(error?.code || error?.data?.error?.code || error?.data?.code || '').trim();
}

function runWithTimeout(operation, timeoutMs, createTimeoutError) {
  let result;
  try {
    result = operation();
  } catch (error) {
    return Promise.reject(error);
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(createTimeoutError()), timeoutMs);
    Promise.resolve(result).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function skillHubDeviceListTimeoutError() {
  const error = new Error('请求设备列表超时，请稍后重试');
  error.code = 'REQUEST_TIMEOUT';
  return error;
}

function skillHubWorkspaceTimeoutError() {
  const error = new Error('等待目标 XiaoBa 响应超时，请确认其运行设备在线并已更新到最新版本。');
  error.code = 'skillhub_device_timeout';
  return error;
}

export function normalizeSkillHubDevices(response) {
  return normalizeActiveRoutableSkillHubDevices(response).filter((device) => (
    Array.isArray(device?.capabilities)
    && (device.runtimeRole === 'desktop'
      ? SKILLHUB_DESKTOP_CAPABILITIES
      : SKILLHUB_WORKSPACE_CAPABILITIES
    ).every((capability) => device.capabilities.includes(capability))
  ));
}

export function normalizeActiveRoutableSkillHubDevices(response) {
  const devices = Array.isArray(response) ? response : (response?.devices || []);
  return devices.filter((device) => (
    (device?.runtimeRole === 'desktop' || device?.runtimeRole === 'server')
    && device?.active === true
    && device?.routeConnected === true
    && device?.routable === true
    && (device.runtimeRole !== 'server' || Number(device?.botUid || 0) > 0)
  ));
}

function supportsSkillHubWorkspace(device) {
  return Array.isArray(device?.capabilities)
    && SKILLHUB_WORKSPACE_CAPABILITIES.every(
      (capability) => device.capabilities.includes(capability),
    );
}

function supportsSkillHubDesktop(device) {
  return Array.isArray(device?.capabilities)
    && SKILLHUB_DESKTOP_CAPABILITIES.every(
      (capability) => device.capabilities.includes(capability),
    );
}

function matchesRuntimeBody(device, bodyID) {
  const expected = String(bodyID || '').trim();
  if (!expected) return false;
  return [device?.bodyId, device?.deviceId]
    .some((value) => String(value || '').trim() === expected);
}

export function resolveSkillHubRuntimeRouteForBot(response, botUID, bodyStatus = null) {
  const registered = Array.isArray(response) ? response : (response?.devices || []);
  const activeRoutable = normalizeActiveRoutableSkillHubDevices(response);
  const requestedBotUID = String(botUID || '').trim();
  const exactServers = activeRoutable.filter((device) => (
    device.runtimeRole === 'server'
    && String(device.botUid || '') === requestedBotUID
  ));
  if (exactServers.length > 0) {
    const capableServers = exactServers.filter(supportsSkillHubWorkspace);
    if (capableServers.length > 0) {
      return { kind: 'server-ready', devices: capableServers, blockedServers: [] };
    }
    // A matching server is authoritative even when it predates the remote
    // SkillHub tools. Falling back to a desktop would switch that unrelated
    // Runtime to the server Bot and can disrupt both running instances.
    return { kind: 'server-upgrade-required', devices: [], blockedServers: exactServers };
  }

  const bodyStatusKnown = bodyStatus && typeof bodyStatus.bound === 'boolean';
  const boundBodyID = bodyStatus?.bound === true
    ? String(bodyStatus?.body_id || bodyStatus?.bodyId || '').trim()
    : '';
  const registeredExactServers = registered.filter((device) => (
    device?.runtimeRole === 'server'
    && String(device?.botUid || '') === requestedBotUID
  ));
  const boundExactServers = boundBodyID
    ? registeredExactServers.filter((device) => matchesRuntimeBody(device, boundBodyID))
    : registeredExactServers;
  if (boundExactServers.length > 0 && (!bodyStatusKnown || bodyStatus?.bound === true)) {
    // Device registration survives temporary disconnects. Keep an offline
    // server Runtime authoritative instead of rebinding the Bot to a desktop.
    return { kind: 'server-offline', devices: [], blockedServers: boundExactServers };
  }

  // A desktop fallback can change which XiaoBa Runtime owns the selected Bot.
  // If the durable binding lookup failed or returned an unexpected payload, we
  // cannot distinguish an unbound Bot from a temporarily unreachable server
  // Bot. Fail closed instead of treating an unknown binding as unbound.
  if (!bodyStatusKnown) {
    return { kind: 'binding-unavailable', devices: [], blockedServers: [] };
  }

  const desktopCandidates = activeRoutable.filter((device) => (
    device.runtimeRole === 'desktop' && supportsSkillHubDesktop(device)
  ));
  if (bodyStatus?.bound === true) {
    const boundDesktops = desktopCandidates.filter((device) => matchesRuntimeBody(device, boundBodyID));
    if (boundDesktops.length > 0) {
      return { kind: 'desktop-fallback', devices: boundDesktops, blockedServers: [] };
    }
    // A durable binding exists but its Runtime is currently unavailable or no
    // longer present in the 24-hour device registry. Never migrate it merely
    // because another desktop happens to be online.
    return { kind: 'runtime-offline', devices: [], blockedServers: [] };
  }
  return {
    kind: 'desktop-fallback',
    devices: desktopCandidates,
    blockedServers: [],
  };
}

export function resolveSkillHubDevicesForBot(devices, botUID) {
  if (!Array.isArray(devices)) return [];
  const requestedBotUID = String(botUID || '').trim();
  const exactServers = devices.filter((device) => (
    device?.runtimeRole === 'server'
    && String(device?.botUid || '') === requestedBotUID
  ));
  if (exactServers.length > 0) return exactServers;
  return devices.filter((device) => device?.runtimeRole === 'desktop');
}

export function resolveAutomaticSkillHubDeviceID(devices) {
  if (!Array.isArray(devices) || devices.length !== 1) return '';
  return String(devices[0]?.deviceId || '');
}

export { normalizeOwnedBots } from '../utils/owned-bots';

export function normalizeAccessibleBots(response, userUid) {
  const bots = Array.isArray(response) ? response : (response?.agents || response?.bots || []);
  return bots.filter((bot) => {
    if (bot?.relation === 'owner') return true;
    // /api/bots is also used as a chat roster and may include a disclosed
    // human friend. A SkillHub friend entry must identify a real Bot owner;
    // otherwise /api/agents/skills cannot resolve a BotDefinition for it.
    if (bot?.relation === 'friend') {
      const botOwnerUID = Number(bot?.owner_id || bot?.owner_uid || 0);
      return botOwnerUID > 0;
    }
    if (bot?.is_owner !== undefined) return Boolean(bot.is_owner);
    const ownerUID = Number(bot?.owner_id || bot?.owner_uid || 0);
    return ownerUID > 0 && ownerUID === Number(userUid);
  }).map((bot) => ({
    ...bot,
    uid: botUID(bot),
    relation: bot?.relation === 'friend' ? 'friend' : 'owner',
  }));
}

function isFriendBot(bot) {
  return bot?.relation === 'friend' || bot?.is_owner === false;
}

function isFriendBotUID(bots, uid) {
  const bot = bots.find((candidate) => String(botUID(candidate)) === String(uid || ''));
  return Boolean(bot && isFriendBot(bot));
}

// A matching name can justify one more read, never a merge or a deletion.
function hasUnlinkedNames(skills) {
  const names = new Set(skills.filter(skill => skill.localOnly && !skill.workspaceReference)
    .map(skill => skill.localName?.trim()).filter(Boolean));
  return names.size > 0 && skills.some(skill => skill.formal && !skill.local
    && names.has((skill.displayName || skill.localName || '').trim()));
}

export function buildCurrentAgentSkills(formalSkills = [], localSkills = []) {
  const formal = Array.isArray(formalSkills) ? formalSkills : [];
  const localByReference = new Map();
  for (const local of Array.isArray(localSkills) ? localSkills : []) {
    const id = String(local?.skillHub?.reference?.skillId || '').trim();
    if (!id) continue;
    if (!localByReference.has(id)) localByReference.set(id, []);
    localByReference.get(id).push(local);
  }
  const formalIDs = new Set(formal.map((skill) => String(skill?.skillId || '').trim()).filter(Boolean));
  const result = formal.map((skill) => {
    const candidates = localByReference.get(String(skill?.skillId || '').trim()) || [];
    const localDetails = candidates.find(local => hasExactLocalSkillReference(skill, local)) || candidates[0] || null;
    return { ...skill, formal: true, local: Boolean(localDetails), localDetails };
  });
  for (const local of (Array.isArray(localSkills) ? localSkills : [])) {
    const reference = local?.skillHub?.reference;
    const skillId = String(reference?.skillId || '').trim();
    if (skillId && formalIDs.has(skillId)) continue;
    const localID = String(local?.localSkillId || local?.relativePath || local?.name || '').trim();
    if (!localID) continue;
    result.push({
      source: 'local',
      skillId: `local:${localID}`,
      version: String(reference?.version || '').trim(),
      contentHash: String(reference?.contentHash || '').trim().toLowerCase(),
      formal: false,
      local: true,
      localOnly: true,
      ...(skillId ? { workspaceReference: skillId } : {}),
      localName: local.name,
      displayName: local.name,
      description: local.description,
      path: local.path,
      relativePath: local.relativePath,
      localSkillId: local.localSkillId,
    });
  }
  return result;
}

export function resolveLocalSkillForAgentSkill(skill, localSkills = []) {
  if (skill?.localDetails?.localSkillId) return skill.localDetails;
  if (!skill?.localOnly) return null;
  const localSkillId = String(skill?.skillId || '').replace(/^local:/, '').trim();
  if (!localSkillId) return null;
  return (Array.isArray(localSkills) ? localSkills : [])
    .find(candidate => String(candidate?.localSkillId || '').trim() === localSkillId) || null;
}

function selectedBotStorageKey(userUid) {
  const uid = String(userUid || '').trim();
  return uid ? `${SKILLHUB_SELECTED_BOT_STORAGE_PREFIX}.${uid}` : '';
}

function browserStorage() {
  return getStorage();
}

export function readRememberedSkillHubBotUID(userUid, storage = browserStorage()) {
  const key = selectedBotStorageKey(userUid);
  if (!key || !storage) return '';
  try {
    return String(storage.getItem(key) || '').trim();
  } catch {
    return '';
  }
}

export function rememberSkillHubBotUID(userUid, botUid, storage = browserStorage()) {
  const key = selectedBotStorageKey(userUid);
  const uid = String(botUid || '').trim();
  if (!key || !storage) return;
  try {
    if (uid) storage.setItem(key, uid);
    else storage.removeItem(key);
  } catch {
    // Storage can be unavailable in hardened or private browser contexts.
  }
}

export function resolvePreferredSkillHubBotUID(bots, userUid, storage = browserStorage()) {
  const remembered = readRememberedSkillHubBotUID(userUid, storage);
  if (remembered && bots.some((bot) => String(botUID(bot)) === remembered)) return remembered;
  const firstUID = botUID(bots[0]);
  return firstUID ? String(firstUID) : '';
}

export function isRetryableSkillHubSwitchError(error) {
  if (isSkillHubWorkspaceSwitchingError(error)) return true;
  if (RETRYABLE_SKILLHUB_SWITCH_ERRORS.has(String(error?.code || ''))) return true;
  return error?.code === 'skillhub_device_request_rejected'
    && [404, 409, 503].includes(Number(error?.status || 0));
}

export function isSkillHubWorkspaceSwitchingError(error) {
  if (String(error?.code || '') === 'WORKSPACE_SWITCHING') return true;
  return String(error?.code || '') === 'SKILLHUB_OPERATION_FAILED'
    && /^Bot Skill workspace ownership is changing \([^\r\n]+\); retry the write\.$/i.test(
      String(error?.message || '').trim(),
    );
}

export function isRetryableSkillHubDeviceListError(error) {
  const status = Number(error?.status || 0);
  if (status > 0) return RETRYABLE_SKILLHUB_DEVICE_LIST_STATUSES.has(status);
  return RETRYABLE_SKILLHUB_DEVICE_LIST_ERRORS.has(String(error?.code || ''));
}

export async function waitForSkillHubWorkspaceAfterSwitch({
  deviceId,
  readWorkspace,
  getDevices = api.getDevices,
  isCurrent = () => true,
  waitFor = wait,
  maxAttempts = SKILLHUB_SWITCH_RETRY_ATTEMPTS,
  timeoutMs = SKILLHUB_SWITCH_TIMEOUT_MS,
  initialDelayMs = SKILLHUB_SWITCH_INITIAL_DELAY_MS,
  retryDelayMs = SKILLHUB_SWITCH_RETRY_DELAY_MS,
  deviceListTimeoutMs = SKILLHUB_DEVICE_LIST_TIMEOUT_MS,
  workspaceTimeoutMs = SKILLHUB_WORKSPACE_TIMEOUT_MS,
  now = () => Date.now(),
}) {
  const deadline = now() + Math.max(1, Number(timeoutMs) || SKILLHUB_SWITCH_TIMEOUT_MS);
  const remainingMs = () => Math.max(0, deadline - now());
  let lastError;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const delayMs = Math.min(
      attempt === 0 ? initialDelayMs : retryDelayMs,
      remainingMs(),
    );
    if (delayMs <= 0) break;
    await waitFor(delayMs);
    if (!isCurrent()) return null;
    if (remainingMs() <= 0) break;

    try {
      const requestTimeoutMs = Math.min(deviceListTimeoutMs, remainingMs());
      const capable = normalizeSkillHubDevices(await runWithTimeout(
        () => getDevices({ timeoutMs: requestTimeoutMs }),
        requestTimeoutMs,
        skillHubDeviceListTimeoutError,
      ));
      const routeReady = capable.some((device) => String(device.deviceId || '') === String(deviceId || ''));
      if (!routeReady) continue;
    } catch (error) {
      if (!isRetryableSkillHubDeviceListError(error)) throw error;
      lastError = error;
      continue;
    }

    try {
      const requestTimeoutMs = Math.min(workspaceTimeoutMs, remainingMs());
      return await runWithTimeout(
        () => readWorkspace(requestTimeoutMs),
        requestTimeoutMs,
        skillHubWorkspaceTimeoutError,
      );
    } catch (error) {
      if (!isRetryableSkillHubSwitchError(error)) throw error;
      lastError = error;
    }
  }
  if (!isCurrent()) return null;
  const error = new Error('目标 XiaoBa 切换超时，请确认其运行设备在线并已更新到最新版本后重试。');
  error.code = 'skillhub_device_switch_timeout';
  error.cause = lastError;
  throw error;
}

export function normalizeViewerSkills(response) {
  const values = Array.isArray(response) ? response : (response?.skills || []);
  return values.map((skill) => {
    const authorValue = skill?.author;
    return {
      ...skill,
      source: String(skill?.source || 'skillhub').trim().toLowerCase(),
      skillId: String(skill?.skillId || skill?.skill_id || skill?.id || '').trim(),
      version: String(skill?.version || '').trim(),
      displayVersion: String(skill?.displayVersion || skill?.display_version || '').trim(),
      revisionNumber: Number(skill?.revisionNumber || skill?.revision_number || 0),
      displayName: String(skill?.displayName || skill?.display_name || skill?.name || '').trim(),
      description: String(skill?.description || '').trim(),
      lastChangedBy: String(skill?.lastChangedBy || skill?.last_changed_by || '').trim(),
      lastChangedAt: String(skill?.lastChangedAt || skill?.last_changed_at || '').trim(),
      author: String(
        (authorValue && typeof authorValue === 'object' ? authorValue.displayName || authorValue.display_name || authorValue.name : authorValue)
        || skill?.publisher
        || '',
      ).trim(),
      publisherDisplayName: String(
        (authorValue && typeof authorValue === 'object' ? authorValue.displayName || authorValue.display_name : '')
        || '',
      ).trim(),
      publisherUid: String(
        (authorValue && typeof authorValue === 'object' ? authorValue.catsCoUid || authorValue.catscoUid || authorValue.cats_co_uid : '')
        || '',
      ).trim(),
      public: skill?.public ?? skill?.is_public ?? false,
    };
  }).filter((skill) => skill.skillId);
}

export function normalizeSkillVersionHistory(response, { currentVersion = '', privateReference = false } = {}) {
  const values = Array.isArray(response) ? response : (response?.versions || []);
  const exactCurrent = String(response?.currentVersion || currentVersion || '').trim();
  return {
    versions: values.map((item) => {
      const version = String(item?.version || item?.latestVersion || item?.latest_version || '').trim();
      const revisionNumber = Number(item?.revisionNumber || item?.revision_number || 0);
      const authorValue = item?.author;
      const publisherDisplayName = String(
        (authorValue && typeof authorValue === 'object' ? authorValue.displayName || authorValue.display_name : '')
        || '',
      ).trim();
      const publisherUid = String(
        (authorValue && typeof authorValue === 'object' ? authorValue.catsCoUid || authorValue.catscoUid || authorValue.cats_co_uid : '')
        || '',
      ).trim();
      const author = String(
        publisherDisplayName
        || (authorValue && typeof authorValue === 'object' ? authorValue.name : authorValue)
        || item?.publisher
        || item?.lastChangedBy
        || item?.last_changed_by
        || '',
      ).trim();
      return {
        source: String(item?.source || 'skillhub').trim().toLowerCase(),
        skillId: String(item?.skillId || item?.skill_id || '').trim(),
        version,
        revisionNumber: Number.isSafeInteger(revisionNumber) && revisionNumber > 0 ? revisionNumber : 0,
        displayName: String(item?.displayName || item?.display_name || item?.name || '').trim(),
        author,
        publisherDisplayName,
        publisherUid,
        lastChangedAt: String(item?.lastChangedAt || item?.last_changed_at || item?.publishedAt || item?.published_at || '').trim(),
        changeSource: String(item?.changeSource || item?.change_source || (privateReference ? '' : 'published')).trim(),
        current: item?.current === true || Boolean(version && exactCurrent && version === exactCurrent),
        privateReference,
      };
    }).filter((item) => item.version),
    nextBeforeRevisionNumber: Number(response?.nextBeforeRevisionNumber || response?.next_before_revision_number || 0),
  };
}
export function normalizeLocalSkills(response) {
  const values = Array.isArray(response) ? response : (response?.skills || []);
  return values.map((skill) => ({
    ...skill,
    name: String(skill?.name || skill?.folder || '').trim(),
    displayName: String(skill?.displayName || skill?.display_name || skill?.title || '').trim(),
    description: String(skill?.description || '').trim(),
    path: String(skill?.path || '').trim(),
    relativePath: String(skill?.relativePath || skill?.relative_path || '').trim(),
    source: String(skill?.source || 'user').trim(),
    skillHub: skill?.skillHub || skill?.skill_hub || null,
    localSkillId: String(skill?.localSkillId || skill?.local_skill_id || '').trim(),
    canShare: skill?.canShare ?? skill?.can_share ?? true,
    shareError: String(skill?.shareError || skill?.share_error || '').trim(),
  })).filter((skill) => skill.name);
}

export async function collectSkillHubWorkspacePages({
  initialWorkspace,
  readPage,
  isCurrent = () => true,
  pageLimit = SKILLHUB_WORKSPACE_PAGE_SIZE,
  maxPages = SKILLHUB_WORKSPACE_MAX_PAGES,
}) {
  if (typeof readPage !== 'function') {
    throw skillHubWorkspacePaginationError('缺少运行工作区分页读取器。');
  }
  let firstPage = initialWorkspace;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (!isCurrent()) return null;
    if (!firstPage) firstPage = await readPage({ limit: pageLimit });
    try {
      return await collectSkillHubWorkspacePageAttempt({
        firstPage,
        readPage,
        isCurrent,
        pageLimit,
        maxPages,
      });
    } catch (error) {
      if (attempt > 0 || String(error?.code || '') !== 'WORKSPACE_CHANGED') throw error;
      firstPage = null;
    }
  }
  throw skillHubWorkspacePaginationError('运行工作区在读取期间持续变化，请稍后刷新。');
}

async function collectSkillHubWorkspacePageAttempt({
  firstPage,
  readPage,
  isCurrent,
  pageLimit,
  maxPages,
}) {
  const firstSkills = Array.isArray(firstPage?.skills) ? firstPage.skills : [];
  const firstPagination = parseSkillHubWorkspacePagination(firstPage, 0);
  if (!firstPagination) {
    return {
      ...firstPage,
      skills: firstSkills,
      legacyTruncated: firstSkills.length >= SKILLHUB_LEGACY_WORKSPACE_MAX_SKILLS,
    };
  }

  const combined = [];
  const seen = new Set();
  let page = firstPage;
  let expectedOffset = 0;
  let pageCount = 0;
  while (page) {
    if (!isCurrent()) return null;
    pageCount += 1;
    if (pageCount > maxPages) {
      throw skillHubWorkspacePaginationError('运行工作区 Skill 数量超过当前分页安全上限。');
    }
    const pagination = parseSkillHubWorkspacePagination(page, expectedOffset);
    if (
      !pagination
      || pagination.revision !== firstPagination.revision
      || pagination.total !== firstPagination.total
    ) {
      throw skillHubWorkspacePaginationError('XiaoBa 返回了不一致的运行工作区分页。');
    }
    const pageSkills = Array.isArray(page?.skills) ? page.skills : [];
    for (const skill of pageSkills) {
      const localSkillID = String(skill?.local_skill_id || skill?.localSkillId || '').trim();
      if (!localSkillID || seen.has(localSkillID)) {
        throw skillHubWorkspacePaginationError('XiaoBa 返回了重复或无效的本地 Skill 标识。');
      }
      seen.add(localSkillID);
      combined.push(skill);
    }
    if (combined.length > firstPagination.total) {
      throw skillHubWorkspacePaginationError('XiaoBa 返回的 Skill 数量超过工作区总数。');
    }
    if (pagination.nextOffset === null) {
      if (combined.length !== firstPagination.total) {
        throw skillHubWorkspacePaginationError('XiaoBa 提前结束了运行工作区分页。');
      }
      return {
        ...firstPage,
        skills: combined,
        next_offset: null,
        truncated: false,
        legacyTruncated: false,
      };
    }
    expectedOffset = pagination.nextOffset;
    page = await readPage({
      offset: expectedOffset,
      limit: pageLimit,
      workspace_revision: firstPagination.revision,
    });
  }
  throw skillHubWorkspacePaginationError('运行工作区分页意外终止。');
}

function parseSkillHubWorkspacePagination(workspace, expectedOffset) {
  const hasPagination = workspace?.workspace_revision !== undefined
    || workspace?.total_skills !== undefined
    || workspace?.page_offset !== undefined
    || workspace?.next_offset !== undefined;
  if (!hasPagination) return null;
  const revision = String(workspace?.workspace_revision || '').trim().toLowerCase();
  const total = Number(workspace?.total_skills);
  const offset = Number(workspace?.page_offset);
  const nextValue = workspace?.next_offset;
  const nextOffset = nextValue === null ? null : Number(nextValue);
  if (
    !SKILLHUB_WORKSPACE_REVISION_PATTERN.test(revision)
    || !Number.isSafeInteger(total)
    || total < 0
    || !Number.isSafeInteger(offset)
    || offset !== expectedOffset
    || (nextOffset !== null && (
      !Number.isSafeInteger(nextOffset)
      || nextOffset <= offset
      || nextOffset > total
    ))
  ) {
    throw skillHubWorkspacePaginationError('XiaoBa 返回了无效的运行工作区分页信息。');
  }
  return { revision, total, offset, nextOffset };
}

function skillHubWorkspacePaginationError(message) {
  const error = new Error(message);
  error.code = 'skillhub_workspace_pagination_invalid';
  return error;
}

export function isLocalSkillShared(skill, installedReference) {
  if (skill?.shareError) return false;
  const reference = skill?.skillHub?.reference;
  const isPublicReference = reference?.skillId
    && !isPrivateSkillHubReference(reference.skillId);
  const matchesInstalledReference = Boolean(
    isPublicReference
    && installedReference
    && reference.version === installedReference.version
    && reference.contentHash === installedReference.contentHash
  );
  return skill?.canShare === false && matchesInstalledReference;
}

// A matching SkillHub id alone is not enough to say that the configured
// version has reached the Runtime. A local workspace can still hold an older
// package while the BotDefinition already points at a newer one.
export function hasExactLocalSkillReference(skill, localSkill) {
  const skillId = String(skill?.skillId || '').trim();
  const version = String(skill?.version || '').trim();
  const contentHash = String(skill?.contentHash || '').trim().toLowerCase();
  const localReference = localSkill?.skillHub?.reference;
  return Boolean(
    skillId
    && version
    && isExactHash(contentHash)
    && String(localReference?.skillId || '').trim() === skillId
    && String(localReference?.version || '').trim() === version
    && String(localReference?.contentHash || '').trim().toLowerCase() === contentHash
  );
}

export function resolveAddedSkillPresentation(skill, catalogueByID, localSkillsByReference, fallbackDetailsByID = {}) {
  const skillId = String(skill?.skillId || '').trim();
  const details = catalogueByID?.get(skillId) || fallbackDetailsByID?.[skillId] || null;
  const candidates = localSkillsByReference?.get(skillId);
  const localDetails = (Array.isArray(candidates) ? candidates : [candidates])
    .find(candidate => hasExactLocalSkillReference(skill, candidate)) || null;
  const privateReference = isPrivateSkillHubReference(skillId);
  return {
    details,
    localDetails,
    hasCompleteReference: hasCompleteSkillHubReference(skill),
    privateReference,
    label: details?.displayName || skill?.displayName || skill?.localName || localDetails?.name || (privateReference ? '私有能力' : skillId),
    description: [details?.presentationSummary?.summary, details?.description, skill?.description, localDetails?.description]
      .find(value => typeof value === 'string' && value.trim())?.trim() || '',
  };
}

export function upsertSkillRef(skills, nextRef, replacedSkillId = '') {
  const previousID = String(replacedSkillId || '').trim();
  let replaced = false;
  const result = (skills || []).flatMap(skill => {
    if (skill.skillId !== nextRef.skillId && (!previousID || skill.skillId !== previousID)) return [skill];
    if (replaced) return [];
    replaced = true;
    return [nextRef];
  });
  return replaced ? result : [...result, nextRef];
}

export function buildSkillLibrary({ catalogue = [], installedByID = new Map(), localSkills = [], query = '' }) {
  const normalizedLocal = normalizeLocalSkillHubSkills(localSkills).map((skill) => {
    const localSkill = localSkills.find((candidate) => (
      candidate.localSkillId === skill.localSkillId
      || candidate.name === skill.displayName
    )) || skill;
    const installedReference = skill.cloudSkillId ? installedByID.get(skill.cloudSkillId) : null;
    const canBind = Boolean(
      (skill.canBind === true || isLocalSkillShared(localSkill, installedReference))
      && skill.cloudSkillId
      && !isPrivateSkillHubReference(skill.cloudSkillId)
      && skill.latestVersion
      && isExactHash(skill.contentHash),
    );
    return {
      ...skill,
      skillId: canBind ? skill.cloudSkillId : `local:${skill.localSkillId || skill.displayName}`,
      canBind,
      localSkill,
      sourceLabel: '本机',
    };
  });
  const localCloudIDs = new Set(normalizedLocal.map((skill) => skill.cloudSkillId).filter(Boolean));
  const normalizedQuery = String(query || '').trim().toLocaleLowerCase();
  const visibleLocal = normalizedQuery
    ? normalizedLocal.filter((skill) => `${skill.displayName} ${skill.description}`.toLocaleLowerCase().includes(normalizedQuery))
    : normalizedLocal;
  const online = catalogue
    .filter((skill) => !localCloudIDs.has(skill.skillId));
  return [...visibleLocal, ...online];
}

function botUID(bot) {
  return bot?.uid ?? bot?.id ?? '';
}

export async function waitForPublishedSkillHubEntry({
  skillId,
  shared,
  getSkill = api.getSkillHubSkill,
  getVersion = api.getSkillHubVersion,
  waitFor = wait,
  maxAttempts = 20,
  retryDelayMs = 1_000,
  deadlineMs = 20_000,
}) {
  let resolved = resolveSkillHubEntry({
    skillId,
    latestVersion: shared?.latestVersion || shared?.latest_version,
    contentHash: shared?.contentHash || shared?.content_hash,
  }, shared);
  let lastError;
  const deadline = Date.now() + Math.max(1_000, Number(deadlineMs) || 20_000);
  for (let attempt = 0; attempt < maxAttempts && Date.now() < deadline; attempt += 1) {
    try {
      if (!resolved.latestVersion || !isExactHash(resolved.contentHash)) {
        const detail = await getSkill(skillId, {
          timeoutMs: Math.max(1, Math.min(5_000, deadline - Date.now())),
        });
        resolved = resolveSkillHubEntry({
          ...resolved,
          skillId,
        }, detail);
      }
      if (!resolved.latestVersion || !isExactHash(resolved.contentHash)) {
        throw new Error('SkillHub 尚未生成可绑定版本的完整哈希。');
      }
      const detail = await getVersion(skillId, resolved.latestVersion, {
        timeoutMs: Math.max(1, Math.min(5_000, deadline - Date.now())),
      });
      const candidate = resolveSkillHubEntry({
        skillId,
        latestVersion: resolved.latestVersion,
        contentHash: resolved.contentHash,
      }, detail);
      if (
        candidate.latestVersion !== resolved.latestVersion
        || candidate.contentHash !== resolved.contentHash
      ) {
        const mismatch = new Error('SkillHub 已发布版本与本次分享结果不一致，已停止自动绑定。');
        mismatch.code = 'skillhub_publish_mismatch';
        throw mismatch;
      }
      return candidate;
    } catch (error) {
      if (error?.code === 'skillhub_publish_mismatch') throw error;
      lastError = error;
      if (attempt < maxAttempts - 1 && Date.now() < deadline) {
        await waitFor(Math.min(retryDelayMs, Math.max(0, deadline - Date.now())));
      }
    }
  }
  throw new Error(`Skill 已上传，等待 SkillHub 发布版本超时：${lastError?.message || '请稍后刷新'}`);
}

// The durable publication entry is an admission record, not a published
// Skill. Keep the browser's observation deliberately read-only: polling never
// claims a lease, retries a worker, or falls back to the legacy publisher.
export async function waitForSkillHubPublicationSource({
  entryRequestId,
  getSourceStatus = api.getSkillHubPublicationSourceStatus,
  getCaptureStatus = api.getSkillHubPublicationCaptureStatus,
  getCloudStatus = api.getSkillHubPublicationCloudStatus,
  getReport = api.getSkillHubPublicationValidationReport,
  waitFor = wait,
  maxAttempts = 12,
  retryDelayMs = 20_000,
  isCurrent = () => true,
}) {
  const id = String(entryRequestId || '').trim();
  if (!id) throw new Error('SkillHub 没有返回持久发布请求标识。');
  let last;
  for (let attempt = 0; attempt < Math.max(1, Number(maxAttempts) || 1); attempt += 1) {
    if (!isCurrent()) return null;
    try {
      const response = await getSourceStatus(id);
      if (!isCurrent()) return null;
      const sourceStatus = response?.sourceStatus || response?.source_status;
      const stage = String(sourceStatus?.stage || '').trim();
      if (stage === 'cancelled') return { entryRequestId: id, stage, sourceStatus };
      if (stage === 'needs_user_action') {
        let report = null;
        try {
          report = await getReport(id);
        } catch {
          // A source failure can precede Cloud's persisted report. Keep the
          // stable source code and let the caller show a retryable diagnosis.
        }
        return { entryRequestId: id, stage, sourceStatus, report };
      }
      if (stage === 'verified') {
        let captureStatus = null;
        try {
          captureStatus = await getCaptureStatus(id);
        } catch {
          // Capture status is an optional deployment capability. Keep polling
          // the source record when an older server does not expose it.
        }
        if (!isCurrent()) return null;
        const capture = captureStatus?.captureStatus || captureStatus?.capture_status;
        if (capture?.stage === 'cancelled') {
          return { entryRequestId: id, stage: 'cancelled', sourceStatus, captureStatus };
        }
        if (capture?.stage === 'needs_user_action') {
          let report = null;
          try {
            report = await getReport(id);
          } catch {
            // Capture failures may not yet have a Cloud report. Preserve the
            // durable capture code for the UI in that case.
          }
          return { entryRequestId: id, stage: 'needs_user_action', sourceStatus, captureStatus, report };
        }
        if (capture?.stage && capture.stage !== 'captured') {
          last = { entryRequestId: id, stage: 'capturing', sourceStatus, captureStatus };
          if (attempt < maxAttempts - 1) await waitFor(retryDelayMs);
          continue;
        }
        let cloudStatus = null;
        try {
          cloudStatus = await getCloudStatus(id);
        } catch {
          // Cloud status is an optional observation and must not turn a valid
          // source verification into a false failure.
        }
        if (!isCurrent()) return null;
        const cloud = cloudStatus?.cloudStatus || cloudStatus?.cloud_status;
        if (cloud?.localIntentState === 'cancelled') {
          return { entryRequestId: id, stage: 'cancelled', sourceStatus, captureStatus, cloudStatus };
        }
        if (cloud?.stage === 'acceptance_recorded') {
          try {
            const report = await getReport(id);
            return { entryRequestId: id, stage: 'report', sourceStatus, captureStatus, cloudStatus, report };
          } catch {
            // The receipt may be recorded before Cloud persists the report;
            // keep the same entry and retry the read on the next poll.
          }
        }
        // A recorded acceptance can precede its report. Keep this entry in
        // observation; otherwise show the available source/Cloud projection.
        if (cloud?.stage !== 'acceptance_recorded') {
          return { entryRequestId: id, stage, sourceStatus, captureStatus, cloudStatus };
        }
        last = { entryRequestId: id, stage, sourceStatus, captureStatus, cloudStatus };
        if (attempt < maxAttempts - 1) await waitFor(retryDelayMs);
        continue;
      }
      last = { entryRequestId: id, stage, sourceStatus };
    } catch (error) {
      last = error;
    }
    if (attempt < maxAttempts - 1) await waitFor(retryDelayMs);
  }
  return { entryRequestId: id, stage: 'waiting', observation: last };
}

export async function waitForSkillHubPublicationCommitStatus({
  entryRequestId,
  getStatus = api.getSkillHubPublicationCommitStatus,
  waitFor = wait,
  maxAttempts = 12,
  retryDelayMs = 20_000,
  isCurrent = () => true,
}) {
  const id = String(entryRequestId || '').trim();
  if (!id) throw new Error('SkillHub 没有返回持久发布请求标识。');
  let last;
  for (let attempt = 0; attempt < Math.max(1, Number(maxAttempts) || 1); attempt += 1) {
    if (!isCurrent()) return null;
    try {
      const response = await getStatus(id);
      if (!isCurrent()) return null;
      const state = String(response?.executionState || response?.execution_state || '').trim();
      if (['published', 'publish_failed', 'failed', 'cancelled', 'rejected'].includes(state)) {
        return { entryRequestId: id, state, response };
      }
      last = { entryRequestId: id, state, response };
    } catch (error) {
      last = error;
    }
    if (attempt < maxAttempts - 1) await waitFor(retryDelayMs);
  }
  return { entryRequestId: id, state: 'waiting', observation: last };
}

export function resolveSharedSkillHubMetadata(shared, publishedVersion) {
  const candidates = [
    shared?.skill_hub,
    shared?.skillHub,
    shared?.skill?.skill_hub,
    shared?.skill?.skillHub,
    publishedVersion?.skill_hub,
    publishedVersion?.skillHub,
    publishedVersion?.manifest?.skillHub,
  ].filter(Boolean);
  const value = (keys) => {
    for (const candidate of candidates) {
      for (const key of keys) {
        const text = String(candidate?.[key] || '').trim();
        if (text) return text;
      }
    }
    return '';
  };
  return {
    author: value(['author']),
    version: value(['version']),
    uploadedAt: value(['uploadedAt', 'uploaded_at']),
  };
}

export function assertSkillHubDeviceResult(result, {
  toolName,
  botUID,
  reference,
  localSkillID,
  workspaceRevision,
} = {}) {
  const expectedSchema = SKILLHUB_DEVICE_SCHEMAS[toolName];
  if (!expectedSchema || result?.schema !== expectedSchema) {
    const error = new Error('本地 XiaoBa 返回了不兼容的 SkillHub 协议，请更新 XiaoBa 后重试。');
    error.code = 'skillhub_device_schema_mismatch';
    throw error;
  }
  if (String(result?.bot_uid || '') !== String(botUID || '')) {
    const error = new Error('本地 XiaoBa 返回了其他 Bot 的操作结果，已停止处理。');
    error.code = 'skillhub_device_bot_mismatch';
    throw error;
  }
  if (
    toolName === SKILLHUB_DEVICE_TOOLS.workspace
    && String(result?.active_bot_uid || '') !== String(botUID || '')
  ) {
    const error = new Error('本地 XiaoBa 的活动 Skill 工作区与当前 Bot 不一致。');
    error.code = 'skillhub_device_workspace_mismatch';
    throw error;
  }
  if (toolName === SKILLHUB_DEVICE_TOOLS.syncWorkspace && (
    String(result?.workspace_revision || '') !== String(workspaceRevision || '')
    || result?.apply_status !== 'applied'
  )) {
    const error = new Error('本地 XiaoBa 未确认当前工作区已完整同步，已停止显示成功状态。');
    error.code = 'skillhub_device_workspace_sync_mismatch';
    throw error;
  }
  if (toolName === SKILLHUB_DEVICE_TOOLS.finalize && reference && (
    String(result?.skill_id || '') !== reference.skillId
    || String(result?.version || '') !== reference.version
    || String(result?.content_hash || '') !== reference.contentHash
  )) {
    const error = new Error('本地 XiaoBa 完成了其他 Skill 版本的对齐，已停止显示成功状态。');
    error.code = 'skillhub_device_finalize_mismatch';
    throw error;
  }
  if (toolName === SKILLHUB_DEVICE_TOOLS.delete && (
    String(result?.local_skill_id || '') !== String(localSkillID || '')
    || result?.deleted !== true
  )) {
    const error = new Error('本地 XiaoBa 未确认删除当前选中的 Skill，已停止显示成功状态。');
    error.code = 'skillhub_device_delete_mismatch';
    throw error;
  }
  return result;
}

export function assertSkillHubPublicationAdmission(result, botUID) {
  if (!result || result.schema_version !== 2
    || !/^pubentry_[a-f0-9]{32}$/.test(String(result.entry_request_id || ''))
    || result.state !== 'waiting_runtime'
    || typeof result.replay !== 'boolean') {
    const error = new Error('SkillHub 没有返回有效的持久发布受理结果。');
    error.code = 'skillhub_publication_admission_invalid';
    throw error;
  }
  // The server-side admission handler already binds the Bot to the
  // authenticated owner. Keep the check here for callers that pass an
  // optional echoed Bot field in future protocol revisions, without requiring
  // one in the intentionally minimal v2 response.
  if (result.bot_uid !== undefined && String(result.bot_uid) !== String(botUID || '')) {
    const error = new Error('SkillHub 持久发布受理了其他 Bot 的请求。');
    error.code = 'skillhub_publication_bot_mismatch';
    throw error;
  }
  return result;
}

function botLabel(bot) {
  return bot?.display_name || bot?.displayName || bot?.username || `Agent ${bot?.uid}`;
}

function isExactHash(value) {
  return /^[0-9a-f]{64}$/.test(String(value || ''));
}

function isPublicSkillHubEntry(skill, expectedSkillID = '') {
  const skillID = String(skill?.skillId || '').trim();
  const expectedID = String(expectedSkillID || '').trim();
  const source = String(skill?.source || '').trim().toLowerCase();
  return Boolean(
    skillID
    && (!expectedID || skillID === expectedID)
    && (!source || source === 'skillhub')
    && !skill?.isLocalSkill
    && !isPrivateSkillHubReference(skillID),
  );
}

async function copyText(value) {
  if (typeof navigator.clipboard?.writeText === 'function') {
    await navigator.clipboard.writeText(value);
    return;
  }
  if (typeof document === 'undefined' || typeof document.execCommand !== 'function') {
    throw new Error('当前浏览器无法自动复制。');
  }
  const textarea = document.createElement('textarea');
  textarea.value = value;
  textarea.setAttribute('readonly', '');
  textarea.setAttribute('aria-hidden', 'true');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  try {
    if (!document.execCommand('copy')) throw new Error('当前浏览器无法自动复制。');
  } finally {
    textarea.remove();
  }
}

export default function SkillHubView({
  user,
  installQueues,
  initialAgent = null,
  initialAgentId = null,
  skillHubUpdateSummary = null,
  onRegisterSkillHubCatalogue,
  onRefreshSkillHubUpdateSummary,
  onStartPublicationRepair,
  onRegisterNavigation,
  viewStateRef,
  embedded = false,
  qingjian = false,
  agentPickerContainer = null,
  gallerySearchContainer = null,
  tourStep, onTourStep, onTourFinish,
}) {
  const feedback = useFeedback();
  // Keep browsing context in the owning workspace, never Agent authority or a
  // writable Definition revision. Those are revalidated on every visit.
  const browseStateRef = useRef(viewStateRef?.current?.userUID === String(user?.uid || '')
    ? { ...viewStateRef.current }
    : { userUID: String(user?.uid || '') });
  const restoredView = browseStateRef.current;
  const [bots, setBots] = useState([]);
  const [selectedBotUID, setSelectedBotUID] = useState('');
  const [definition, setDefinition] = useState({ skills: [], revision: 0 });
  const [viewerSkills, setViewerSkills] = useState([]);
  const [definitionBotUID, setDefinitionBotUID] = useState('');
  const [query, setQuery] = useState(restoredView.query || '');
  const [addedSkillQuery, setAddedSkillQuery] = useState(restoredView.addedSkillQuery || '');
  const [catalogue, setCatalogue] = useState(restoredView.catalogue || []);
  const [botsError, setBotsError] = useState('');
  const [loadingBots, setLoadingBots] = useState(true);
  const [loadingDefinition, setLoadingDefinition] = useState(false);
  const [loadingCatalogue, setLoadingCatalogue] = useState(true);
  const [catalogueError, setCatalogueError] = useState('');
  const [definitionError, setDefinitionError] = useState('');
  const [localSkills, setLocalSkills] = useState([]);
  const [localWorkspaceRevision, setLocalWorkspaceRevision] = useState('');
  const [localWorkspaceIncomplete, setLocalWorkspaceIncomplete] = useState(false);
  const [localSkillsError, setLocalSkillsError] = useState('');
  const [localNotice, setLocalNotice] = useState('');
  const [publicationReports, setPublicationReports] = useState({});
  const [loadingLocalSkills, setLoadingLocalSkills] = useState(false);
  const [libraryLocalSkills, setLibraryLocalSkills] = useState([]);
  const [libraryLocalError, setLibraryLocalError] = useState('');
  const [loadingLibraryLocalSkills, setLoadingLibraryLocalSkills] = useState(true);
  const [sharingSkill, setSharingSkill] = useState('');
  const [publicationCapabilities, setPublicationCapabilities] = useState(null);
  const [syncingWorkspace, setSyncingWorkspace] = useState(false);
  const [saving, setSaving] = useState(false);
  const [activeSection, setActiveSection] = useState(() => {
    // Older workspace snapshots can still point at the retired directory tab.
    if (restoredView.activeSection) return restoredView.activeSection === 'catalogue' ? 'catalogue' : 'added';
    return embedded && !initialAgent && !initialAgentId ? 'catalogue' : 'added';
  });
  const [skillAction, setSkillAction] = useState(null);
  const [actionNotice, setActionNotice] = useState('');
  const [devices, setDevices] = useState([]);
  const [selectedDeviceID, setSelectedDeviceID] = useState('');
  const [loadingDevices, setLoadingDevices] = useState(true);
  const [runtimeRouteError, setRuntimeRouteError] = useState('');
  const selectedBotUIDRef = useRef('');
  const selectedDeviceIDRef = useRef('');
  const devicesRef = useRef([]);
  const definitionBotUIDRef = useRef('');
  const definitionRequestRef = useRef(0);
  const devicesRequestRef = useRef(0);
  const botsRequestRef = useRef(0);
  const libraryRequestRef = useRef(0);
  const catalogueRequestRef = useRef(0);
  const lastCatalogueQuery = useRef(query);
  const localRequestRef = useRef(0);
  const recheckedInventory = useRef('');
  const saveRequestRef = useRef(0);
  const publicationObservationRef = useRef(0);
  const publicationRepairRef = useRef(null);
  const publicationReportRequestsRef = useRef(new Map());
  const skillMutationRef = useRef('');
  const requestedBotSwitchRef = useRef('');
  const previousBotUIDRef = useRef(restoredView.selectedBotUID || '');

  useEffect(() => () => {
    publicationObservationRef.current += 1;
  }, [user?.uid]);

  useEffect(() => {
    if (viewStateRef) viewStateRef.current = browseStateRef.current;
  }, [viewStateRef]);

  useEffect(() => {
    Object.assign(browseStateRef.current, {
      query, addedSkillQuery, activeSection, catalogue,
      ...(selectedBotUID ? { selectedBotUID } : {}),
    });
  }, [query, addedSkillQuery, activeSection, catalogue, selectedBotUID]);

  useEffect(() => () => {
    // Responses from a previous visit must not revive state or trigger a
    // workspace request after this view has been left.
    devicesRequestRef.current += 1;
    botsRequestRef.current += 1;
    catalogueRequestRef.current += 1;
    libraryRequestRef.current += 1;
    definitionRequestRef.current += 1;
    localRequestRef.current += 1;
    saveRequestRef.current += 1;
    publicationRepairRef.current = null;
    publicationReportRequestsRef.current.clear();
  }, []);

  useEffect(() => {
    selectedBotUIDRef.current = selectedBotUID;
    if (selectedBotUID && selectedBotUID !== previousBotUIDRef.current) {
      setAddedSkillQuery('');
    }
    if (selectedBotUID) previousBotUIDRef.current = selectedBotUID;
    saveRequestRef.current += 1;
    skillMutationRef.current = '';
    setSaving(false);
    setSkillAction(null);
    setActionNotice('');
    setDefinitionError('');
  }, [selectedBotUID]);

  useEffect(() => {
    if (!actionNotice) return undefined;
    const timer = window.setTimeout(() => setActionNotice(''), 3000);
    return () => window.clearTimeout(timer);
  }, [actionNotice]);

  const definitionReady = Boolean(
    selectedBotUID
    && definitionBotUID === selectedBotUID
    && !loadingDefinition,
  );

  const selectedAgentIsFriend = isFriendBotUID(bots, selectedBotUID);
  const localQueues = useMemo(() => new Map(), [user?.uid]);
  const installQueue = useMemo(() => {
    const queues = installQueues || localQueues;
    const key = JSON.stringify([user?.uid, selectedBotUID, selectedAgentIsFriend]);
    if (!queues.has(key)) queues.set(key, createSkillInstallQueue());
    return queues.get(key);
  }, [installQueues, localQueues, selectedBotUID, selectedAgentIsFriend, user?.uid]);
  const installs = useSyncExternalStore(installQueue.subscribe, installQueue.getSnapshot);
  useEffect(() => {
    if (definitionReady) installQueue.reconcile(definition.skills);
  }, [definitionReady, definition.skills, installQueue]);

  const visiblePublicationReports = useMemo(() => {
    if (selectedAgentIsFriend || !shouldUseDurablePublicationUI(publicationCapabilities)) return {};
    return Object.fromEntries(localSkills.map(skill => {
      const key = publicationReportStorageKey(user?.uid, selectedDeviceID, selectedBotUID, skill);
      return [skill.localSkillId, publicationReports[key] || null];
    }));
  }, [localSkills, publicationCapabilities, publicationReports, selectedAgentIsFriend, selectedBotUID, selectedDeviceID, user?.uid]);

  const installedByID = useMemo(() => new Map(
    (definition.skills || []).map((skill) => [skill.skillId, skill]),
  ), [definition.skills]);

  // One merged view of every capability this Agent already owns: the Definition
  // supplies the reference and version, the Runtime workspace supplies the Skill
  // name that a catalogue install would collide with.
  const installedCapabilities = useMemo(() => {
    const merged = new Map();
    for (const skill of definition.skills || []) {
      const skillId = String(skill?.skillId || '').trim();
      if (!skillId) continue;
      merged.set(skillId, {
        skillId,
        name: String(skill?.displayName || skill?.localName || '').trim(),
        version: String(skill?.version || '').trim(),
      });
    }
    for (const skill of (selectedAgentIsFriend ? [] : localSkills)) {
      const localSkillId = String(skill?.localSkillId || '').trim();
      const skillId = String(skill?.skillHub?.reference?.skillId || '').trim()
        || String(skill?.cloudSkillId || '').trim()
        || (localSkillId ? `local:${localSkillId}` : '');
      if (!skillId) continue;
      const previous = merged.get(skillId) || {};
      merged.set(skillId, {
        ...previous,
        skillId,
        name: String(skill?.name || skill?.displayName || previous.name || '').trim(),
        version: String(previous.version || skill?.latestVersion || '').trim(),
      });
    }
    return [...merged.values()];
  }, [definition.skills, localSkills, selectedAgentIsFriend]);

  const runtimeWorkspaceKnown = !selectedAgentIsFriend
    && Boolean(localWorkspaceRevision)
    && !localWorkspaceIncomplete
    && !loadingLocalSkills
    && !localSkillsError
    && !runtimeRouteError;
  const librarySkills = useMemo(() => buildSkillLibrary({
    catalogue,
    installedByID,
    localSkills: libraryLocalSkills,
    query,
  }), [catalogue, installedByID, libraryLocalSkills, query]);

  const catalogueByID = useMemo(() => new Map([
    ...viewerSkills.map((skill) => [skill.skillId, skill]),
    ...librarySkills.filter((skill) => !skill.isLocalSkill).flatMap((skill) => {
      const entries = [[skill.skillId, skill]];
      if (skill.cloudSkillId) entries.push([skill.cloudSkillId, skill]);
      return entries;
    }),
  ]), [librarySkills, viewerSkills]);

  useEffect(() => {
    const publicCatalogue = new Map(
      librarySkills
        .filter((skill) => isPublicSkillHubEntry(skill))
        .flatMap((skill) => {
          const entries = [[skill.skillId, skill]];
          if (skill.cloudSkillId) entries.push([skill.cloudSkillId, skill]);
          return entries;
        }),
    );
    onRegisterSkillHubCatalogue?.(publicCatalogue);
  }, [librarySkills, onRegisterSkillHubCatalogue]);

  const displaySkills = useMemo(() => {
    const addedTimes = readSkillAdditionTimes(user?.uid, selectedBotUID);
    return buildCurrentAgentSkills(
      selectedAgentIsFriend ? viewerSkills : definition.skills,
      selectedAgentIsFriend ? [] : localSkills,
    ).map(skill => ({ ...skill, addedAt: skill.addedAt || skill.added_at || skill.installedAt || skill.installed_at || addedTimes[skill.skillId] }));
  }, [definition.skills, localSkills, selectedAgentIsFriend, selectedBotUID, user?.uid, viewerSkills]);

  const addedSkillPresentationByID = useMemo(() => {
    const references = new Map(displaySkills.map(skill => [skill.skillId, skill.localDetails]));
    return new Map(displaySkills.map(skill => [
      skill.skillId, resolveAddedSkillPresentation(skill, catalogueByID, references, skillHubUpdateSummary?.detailsBySkillID),
    ]));
  }, [catalogueByID, displaySkills, skillHubUpdateSummary?.detailsBySkillID]);

  // A sync can finish between the initial definition and workspace reads.
  // Never apply, switch devices or drop the first inventory on a failed retry.
  useEffect(() => {
    if (activeSection !== 'added' || !definitionReady || !runtimeWorkspaceKnown || !selectedDeviceID
      || saving || syncingWorkspace || sharingSkill || skillAction || installs.busy || !hasUnlinkedNames(displaySkills)) return;
    const key = JSON.stringify([user?.uid, selectedBotUID, selectedDeviceID, definition.revision]);
    if (recheckedInventory.current === key) return;
    const requestID = localRequestRef.current;
    const definitionRequest = definitionRequestRef.current;
    const token = getToken();
    const revision = getAuthRevision();
    let cancelled = false;
    const current = () => !cancelled && requestID === localRequestRef.current
      && definitionRequest === definitionRequestRef.current && selectedBotUIDRef.current === selectedBotUID
      && selectedDeviceIDRef.current === selectedDeviceID && isCurrentAuthSession(token, revision);
    const timer = setTimeout(async () => {
      if (!current()) return;
      recheckedInventory.current = key;
      const toolName = SKILLHUB_DEVICE_TOOLS.workspace;
      try {
        const workspace = await collectSkillHubWorkspacePages({
          isCurrent: current,
          readPage: async payload => assertSkillHubDeviceResult(await requestSkillHubDeviceTool({
            deviceId: selectedDeviceID, ownerUserId: user.uid, toolName,
            payload: { bot_uid: selectedBotUID, ...payload }, timeoutMs: 20_000,
          }), { toolName, botUID: selectedBotUID }),
        });
        if (!current() || !workspace?.workspace_revision || workspace.legacyTruncated
          || String(workspace.bot_uid) !== selectedBotUID) return;
        setLocalSkills(normalizeLocalSkills(workspace));
        setLocalWorkspaceRevision(workspace.workspace_revision);
      } catch {
        // The original records remain separately manageable without proof of identity.
      }
    }, 800);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [activeSection, definitionReady, definition.revision, runtimeWorkspaceKnown, selectedDeviceID, selectedBotUID,
    user?.uid, displaySkills, saving, syncingWorkspace, sharingSkill, skillAction, installs.busy]);

  useEffect(() => {
    if (!definitionReady || !runtimeWorkspaceKnown || installs.busy) return;
    const appliedIDs = definition.skills
      .filter(skill => addedSkillPresentationByID.get(skill.skillId)?.localDetails)
      .map(skill => skill.skillId);
    installQueue.confirmApplied(appliedIDs);
  }, [addedSkillPresentationByID, definition.skills, definitionReady, installQueue, installs.busy, runtimeWorkspaceKnown]);

  const selectedAgent = useMemo(() => (
    bots.find((bot) => String(botUID(bot)) === selectedBotUID) || null
  ), [bots, selectedBotUID]);

  const updateSummaryForBot = useCallback((bot) => {
    const uid = String(botUID(bot) || '').trim();
    if (!uid || isFriendBot(bot)) return null;
    return skillHubUpdateSummary?.byBot?.[uid] || null;
  }, [skillHubUpdateSummary]);

  const agentOptions = useMemo(() => bots.map((bot) => {
    const summary = updateSummaryForBot(bot);
    const count = Number(summary?.count || 0);
    return {
      value: String(botUID(bot)),
      label: botLabel(bot),
      updateCount: ['ready', 'partial'].includes(summary?.status) && Number.isSafeInteger(count) && count > 0 ? count : 0,
    };
  }), [bots, updateSummaryForBot]);
  const loadDevices = useCallback(async (options = {}) => {
    const requestID = ++devicesRequestRef.current;
    const requestedBotUID = selectedBotUIDRef.current;
    const isCurrent = () => requestID === devicesRequestRef.current
      && requestedBotUID === selectedBotUIDRef.current;
    setLoadingDevices(true);
    try {
      const [deviceResponse, bodyStatus] = await Promise.all([
        api.getDevices(),
        api.getBotBodyStatus(requestedBotUID).catch(() => null),
      ]);
      if (!isCurrent()) return [];
      const route = resolveSkillHubRuntimeRouteForBot(
        deviceResponse,
        requestedBotUID,
        bodyStatus,
      );
      const capable = route.devices;
      if (
        route.kind === 'server-upgrade-required'
        || route.kind === 'server-offline'
        || route.kind === 'runtime-offline'
        || route.kind === 'binding-unavailable'
      ) {
        requestedBotSwitchRef.current = '';
        localRequestRef.current += 1;
        setLocalSkills([]);
        setLocalWorkspaceRevision('');
        setLocalWorkspaceIncomplete(false);
        setLocalNotice('');
        setLocalSkillsError('');
        if (route.kind === 'server-upgrade-required') {
          setRuntimeRouteError('当前助手的服务器需要升级，暂时无法读取工作区。');
        } else if (route.kind === 'server-offline') {
          setRuntimeRouteError('当前助手的服务器暂未连接。');
        } else if (route.kind === 'binding-unavailable') {
          setRuntimeRouteError('暂时无法确认当前助手的运行环境。');
        } else {
          setRuntimeRouteError('当前助手的运行环境暂未连接。');
        }
      } else {
        setRuntimeRouteError('');
      }
      const next = resolveAutomaticSkillHubDeviceID(capable);
      devicesRef.current = capable;
      setDevices(capable);
      const nextDevice = capable.find(device => String(device?.deviceId || '') === next);
      if (
        options.allowBotSwitchOnChange === true
        && next
        && nextDevice?.runtimeRole === 'desktop'
        && next !== selectedDeviceIDRef.current
      ) {
        requestedBotSwitchRef.current = selectedBotUIDRef.current;
      }
      if (nextDevice?.runtimeRole === 'server') requestedBotSwitchRef.current = '';
      selectedDeviceIDRef.current = next;
      setSelectedDeviceID(next);
      return capable;
    } catch (error) {
      if (!isCurrent()) return [];
      requestedBotSwitchRef.current = '';
      setRuntimeRouteError('');
      devicesRef.current = [];
      setDevices([]);
      selectedDeviceIDRef.current = '';
      localRequestRef.current += 1;
      setSelectedDeviceID('');
      setLocalSkillsError(error?.message || '无法读取本地 XiaoBa 设备。');
      setLocalWorkspaceIncomplete(false);
      return [];
    } finally {
      if (isCurrent()) setLoadingDevices(false);
    }
  }, []);

  const loadBots = useCallback(async () => {
    const requestID = ++botsRequestRef.current;
    const requestedUID = String(initialAgentId || botUID(initialAgent) || '');
    const requestedAgent = requestedUID ? {
      ...initialAgent,
      id: initialAgent?.id || requestedUID,
      uid: initialAgent?.uid || requestedUID,
      display_name: initialAgent?.display_name || initialAgent?.username || `Agent ${requestedUID}`,
      relation: 'owner',
      is_owner: true,
    } : null;
    setLoadingBots(true);
    setBotsError('');
    try {
      const response = await api.getMyBots();
      if (requestID !== botsRequestRef.current) return;
      const accessible = normalizeAccessibleBots(response, user?.uid);
      if (requestedUID && !accessible.some((bot) => String(botUID(bot)) === requestedUID)) {
        accessible.push(requestedAgent);
      }
      setBots(accessible);
      setSelectedBotUID((current) => {
        if (requestedUID && accessible.some((bot) => String(botUID(bot)) === requestedUID)) {
          return requestedUID;
        }
        if (current && accessible.some((bot) => String(botUID(bot)) === current)) return current;
        const restoredUID = browseStateRef.current.selectedBotUID;
        if (restoredUID && accessible.some((bot) => String(botUID(bot)) === restoredUID)) return restoredUID;
        return resolvePreferredSkillHubBotUID(accessible, user?.uid);
      });
    } catch (error) {
      if (requestID !== botsRequestRef.current) return;
      if (requestedAgent) {
        setBots([requestedAgent]);
        setSelectedBotUID(requestedUID);
      }
      setBotsError([401, 403].includes(error?.status) ? '当前账号无法查看助手，请确认登录账号或联系所有者。' : '暂时无法读取助手列表。');
    } finally {
      if (requestID === botsRequestRef.current) setLoadingBots(false);
    }
  }, [initialAgent, initialAgentId, user?.uid]);

  const loadDefinition = useCallback(async (botUID = selectedBotUIDRef.current) => {
    const requestedBotUID = String(botUID || '');
    const requestID = definitionRequestRef.current + 1;
    definitionRequestRef.current = requestID;
    if (!requestedBotUID) {
      setDefinition({ skills: [], revision: 0 });
      definitionBotUIDRef.current = '';
      setDefinitionBotUID('');
      setLoadingDefinition(false);
      return null;
    }
    if (definitionBotUIDRef.current !== requestedBotUID) {
      setDefinition({ skills: [], revision: 0 });
      definitionBotUIDRef.current = '';
      setDefinitionBotUID('');
    }
    setLoadingDefinition(true);
    setDefinitionError('');
    try {
      const friend = isFriendBotUID(bots, requestedBotUID);
      const response = friend
        ? await api.getAgentSkills(requestedBotUID)
        : await api.getBotDefinitionSkills(requestedBotUID);
      if (
        requestID !== definitionRequestRef.current
        || requestedBotUID !== selectedBotUIDRef.current
      ) return null;
      const next = {
        ...response,
        skills: friend ? normalizeViewerSkills(response) : (Array.isArray(response?.skills) ? response.skills : []),
        revision: Number(response?.revision || 0),
      };
      setViewerSkills(friend ? next.skills : []);
      setDefinition(next);
      definitionBotUIDRef.current = requestedBotUID;
      setDefinitionBotUID(requestedBotUID);
      return next;
    } catch (error) {
      if (
        requestID !== definitionRequestRef.current
        || requestedBotUID !== selectedBotUIDRef.current
      ) return null;
      setDefinitionError(error?.message || '无法读取当前 Agent 的能力配置');
      return null;
    } finally {
      if (
        requestID === definitionRequestRef.current
        && requestedBotUID === selectedBotUIDRef.current
      ) setLoadingDefinition(false);
    }
  }, [bots]);

  const searchCatalogue = useCallback(async (searchQuery = '') => {
    lastCatalogueQuery.current = searchQuery;
    const requestID = catalogueRequestRef.current + 1;
    catalogueRequestRef.current = requestID;
    setLoadingCatalogue(true);
    setCatalogueError('');
    try {
      const response = await api.searchSkillHubSkills(skillSourceQuery(searchQuery), { searchMode: 'name' });
      if (requestID !== catalogueRequestRef.current) return;
      setCatalogue(normalizeSkillHubSkills(response));
    } catch (error) {
      if (requestID !== catalogueRequestRef.current) return;
      if ([401, 403].includes(error?.status)) {
        setCatalogue([]);
        browseStateRef.current.catalogue = [];
      }
      setCatalogueError(error?.message || 'SkillHub 暂时无法访问');
    } finally {
      if (requestID === catalogueRequestRef.current) setLoadingCatalogue(false);
    }
  }, []);

  // Keep live filtering in sync with older servers that return only the last search.
  useEffect(() => {
    if (!qingjian || activeSection !== 'catalogue' || query === lastCatalogueQuery.current) return;
    const timer = setTimeout(() => {
      if (query !== lastCatalogueQuery.current) searchCatalogue(query);
    }, query ? 300 : 0);
    return () => clearTimeout(timer);
  }, [qingjian, activeSection, query, searchCatalogue]);

  const loadLibraryLocalSkills = useCallback(async () => {
    const requestID = ++libraryRequestRef.current;
    setLoadingLibraryLocalSkills(true);
    setLibraryLocalError('');
    try {
      const skills = normalizeLocalSkillHubSkills(await api.getLocalSkills());
      if (requestID === libraryRequestRef.current) setLibraryLocalSkills(skills);
    } catch (error) {
      if (requestID !== libraryRequestRef.current) return;
      if ([401, 403].includes(error?.status)) setLibraryLocalSkills([]);
      setLibraryLocalError(error?.message || '暂时无法读取本机能力。');
    } finally {
      if (requestID === libraryRequestRef.current) setLoadingLibraryLocalSkills(false);
    }
  }, []);

  const loadLocalWorkspace = useCallback(async (
    botUID = selectedBotUIDRef.current,
    deviceID = selectedDeviceID,
    options = {},
  ) => {
    const requestedBotUID = String(botUID || '');
    const requestedDeviceID = String(deviceID || '');
    const requestID = localRequestRef.current + 1;
    localRequestRef.current = requestID;
    if (!requestedBotUID || !requestedDeviceID) {
      setLocalSkills([]);
      setLocalWorkspaceRevision('');
      setLocalWorkspaceIncomplete(false);
      setLocalNotice('');
      setLoadingLocalSkills(false);
      return;
    }
    const selectedDevice = devicesRef.current.find(
      device => String(device?.deviceId || '') === requestedDeviceID,
    );
    const isServerRuntime = selectedDevice?.runtimeRole === 'server';
    const explicitBotSwitch = !isServerRuntime
      && requestedBotSwitchRef.current === requestedBotUID;
    const allowBotSwitch = !isServerRuntime
      && (options.allowBotSwitch === true || explicitBotSwitch);
    if (isServerRuntime) requestedBotSwitchRef.current = '';
    if (explicitBotSwitch) requestedBotSwitchRef.current = '';
    setLoadingLocalSkills(true);
    // Do not leave the previous Bot's cards actionable while XiaoBa switches
    // its active workspace. The local bridge reads the currently active
    // workspace, so stale cards could otherwise upload the wrong Skill.
    setLocalSkills([]);
    setLocalWorkspaceRevision('');
    setLocalWorkspaceIncomplete(false);
    setLocalSkillsError('');
    setLocalNotice('');
    const isCurrentRequest = () => (
      requestID === localRequestRef.current
      && requestedBotUID === selectedBotUIDRef.current
      && requestedDeviceID === selectedDeviceIDRef.current
    );
    try {
      const invoke = async (toolName, payload, timeoutMs) => {
        try {
          return assertSkillHubDeviceResult(
            await requestSkillHubDeviceTool({
              deviceId: requestedDeviceID,
              ownerUserId: user?.uid,
              toolName,
              payload: { bot_uid: requestedBotUID, ...payload },
              timeoutMs,
            }),
            { toolName, botUID: requestedBotUID },
          );
        } catch (error) {
          if (
            toolName === SKILLHUB_DEVICE_TOOLS.workspace
            && error?.code === 'skillhub_device_timeout'
          ) {
            throw skillHubWorkspaceTimeoutError();
          }
          throw error;
        }
      };
      let workspace;
      let switchAccepted = false;
      let recoverySwitchAttempted = false;
      const requestBotSwitch = async ({ resubmit = false } = {}) => {
        if (switchAccepted && !resubmit) return;
        if (resubmit) {
          if (recoverySwitchAttempted) return;
          // The connector may accept a switch even when its response is lost
          // or reports a transient state. Count the attempt before awaiting so
          // workspace polling can never turn recovery into a restart loop.
          recoverySwitchAttempted = true;
        }
        await invoke(SKILLHUB_DEVICE_TOOLS.switchBot, {}, 10_000);
        switchAccepted = true;
      };
      const waitForWorkspace = () => waitForSkillHubWorkspaceAfterSwitch({
        deviceId: requestedDeviceID,
        readWorkspace: async (timeoutMs) => {
          try {
            return await invoke(SKILLHUB_DEVICE_TOOLS.workspace, {
              limit: SKILLHUB_WORKSPACE_PAGE_SIZE,
            }, timeoutMs);
          } catch (error) {
            if (
              error?.code === 'BOT_NOT_ACTIVE'
              && allowBotSwitch
              && isCurrentRequest()
            ) {
              // One newer intent can be lost with the connector process that
              // an earlier switch restarts. Re-submit it once to the new
              // connector, then only poll so a broken workspace cannot cause
              // a restart loop.
              await requestBotSwitch({ resubmit: true });
            }
            throw error;
          }
        },
        isCurrent: isCurrentRequest,
      });
      if (explicitBotSwitch) {
        try {
          await requestBotSwitch();
        } catch (error) {
          if (!isRetryableSkillHubSwitchError(error)) throw error;
        }
        if (!isCurrentRequest()) return;
        setLocalNotice('正在切换本地 Bot，等待 XiaoBa 重新连接…');
        workspace = await waitForWorkspace();
        if (!workspace) return;
      } else {
        try {
          workspace = await invoke(SKILLHUB_DEVICE_TOOLS.workspace, {
            limit: SKILLHUB_WORKSPACE_PAGE_SIZE,
          }, 20_000);
        } catch (error) {
          if (!isCurrentRequest()) return;
          if (error?.code === 'BOT_NOT_ACTIVE') {
            if (isServerRuntime) {
              throw new Error('该服务器 XiaoBa 当前没有运行所选 Agent，请确认服务器部署与 Agent 绑定。');
            }
            if (!allowBotSwitch) {
              setLocalNotice('当前 Bot 尚未在本地 XiaoBa 激活。');
              return;
            }
            await requestBotSwitch();
          } else if (
            !isSkillHubWorkspaceSwitchingError(error)
            && !(allowBotSwitch && isRetryableSkillHubSwitchError(error))
          ) {
            throw error;
          }
          if (!isCurrentRequest()) return;
          setLocalNotice('正在切换本地 Bot，等待 XiaoBa 重新连接…');
          workspace = await waitForWorkspace();
          if (!workspace) return;
        }
      }
      if (!isCurrentRequest()) return;
      workspace = await collectSkillHubWorkspacePages({
        initialWorkspace: workspace,
        readPage: (payload) => invoke(SKILLHUB_DEVICE_TOOLS.workspace, payload, 20_000),
        isCurrent: isCurrentRequest,
      });
      if (!workspace || !isCurrentRequest()) return;
      if (String(workspace?.bot_uid || '') !== requestedBotUID) {
        throw new Error('XiaoBa 返回了其他 Agent 的运行工作区，已停止展示。');
      }
      const skills = normalizeLocalSkills(workspace);
      setLocalSkills(skills);
      setPublicationReports(current => {
        const next = { ...current };
        for (const skill of skills) {
          const key = publicationReportStorageKey(user?.uid, requestedDeviceID, requestedBotUID, skill);
          const hint = key && readPublicationReportHint(key);
          if (hint && !next[key]) next[key] = { ...hint, skillName: skill.displayName || skill.name };
          if (next[key]?.loading) next[key] = { ...next[key], loading: false };
        }
        return next;
      });
      setLocalWorkspaceRevision(String(workspace?.workspace_revision || '').trim().toLowerCase());
      setLocalWorkspaceIncomplete(workspace?.legacyTruncated === true);
      setLocalNotice(workspace?.legacyTruncated === true
        ? `目标 XiaoBa Runtime 未提供分页信息，当前列表可能不完整（已读取 ${workspace.skills.length} 个 Skill）；请升级该 Runtime 后刷新。`
        : '');
    } catch (error) {
      if (!isCurrentRequest()) return;
      setLocalSkills([]);
      setLocalWorkspaceRevision('');
      setLocalWorkspaceIncomplete(false);
      if (error?.code === 'BOT_ACTIVE_ON_SERVER_RUNTIME') {
        setLocalSkillsError('当前 Agent 已在服务器运行，已停止切换本地 XiaoBa。请刷新页面；若服务器版本较旧，请升级后重试。');
      } else if (error?.code === 'BOT_BOUND_TO_OTHER_RUNTIME') {
        setLocalSkillsError('当前 Agent 已绑定其他 XiaoBa Runtime，已停止切换本地 XiaoBa。请恢复原运行环境后刷新。');
      } else if (error?.code === 'BOT_RUNTIME_BINDING_UNAVAILABLE') {
        setLocalSkillsError('暂时无法确认当前 Agent 的运行环境绑定。为避免误切换，已停止操作，请稍后刷新。');
      } else {
        setLocalSkillsError(error?.message || '无法连接 XiaoBa 运行环境，请确认对应 XiaoBa 在线并已更新到最新版本。');
      }
    } finally {
      if (isCurrentRequest()) setLoadingLocalSkills(false);
    }
  }, [selectedDeviceID, user?.uid]);

  const refreshLocalWorkspace = useCallback(async () => {
    const previousDeviceID = selectedDeviceIDRef.current;
    const capable = await loadDevices({ allowBotSwitchOnChange: true });
    const deviceID = resolveAutomaticSkillHubDeviceID(capable);
    if (!deviceID) return;
    // A newly discovered desktop changes selectedDeviceID and the normal
    // effect below will load it once. Only refresh directly when the route did
    // not change, avoiding duplicate RPCs on offline -> online recovery.
    if (deviceID !== previousDeviceID) return;
    await loadLocalWorkspace(
      selectedBotUIDRef.current,
      deviceID,
      { allowBotSwitch: true },
    );
  }, [loadDevices, loadLocalWorkspace]);

  const applyDefinitionToRuntime = useCallback(async (botUID, route) => {
    const requestedBotUID = String(botUID || '').trim();
    const requestedDeviceID = route ? route.deviceId : selectedDeviceIDRef.current;
    const selectedDevice = route || devicesRef.current.find(
      device => String(device?.deviceId || '') === requestedDeviceID,
    );
    if (!requestedBotUID || !requestedDeviceID) return { status: 'unavailable' };
    if (!selectedDevice?.capabilities?.includes(SKILLHUB_DEVICE_TOOLS.applyDefinition)) {
      return { status: 'unsupported' };
    }
    try {
      const result = assertSkillHubDeviceResult(await requestSkillHubDeviceTool({
        deviceId: requestedDeviceID,
        ownerUserId: user?.uid,
        toolName: SKILLHUB_DEVICE_TOOLS.applyDefinition,
        payload: { bot_uid: requestedBotUID },
        timeoutMs: SKILLHUB_APPLY_DEFINITION_TIMEOUT_MS,
      }), {
        toolName: SKILLHUB_DEVICE_TOOLS.applyDefinition,
        botUID: requestedBotUID,
      });
      if (result?.applied !== true || (result.apply_status || result.applyStatus) === 'degraded') return { status: 'pending', result };
      if (!route) await loadLocalWorkspace(requestedBotUID, requestedDeviceID);
      return { status: 'applied', result };
    } catch (error) {
      // The Definition write has already succeeded. Keep that success visible
      // while allowing the next refresh/retry to complete Runtime application.
      return { status: 'pending', error };
    }
  }, [loadLocalWorkspace, user?.uid]);

  const syncWorkspaceToAgent = useCallback(async () => {
    const requestedBotUID = selectedBotUIDRef.current;
    const requestedDeviceID = selectedDeviceIDRef.current;
    const selectedDevice = devicesRef.current.find(
      device => String(device?.deviceId || '') === requestedDeviceID,
    );
    const supportsSync = selectedDevice?.capabilities?.includes(
      SKILLHUB_DEVICE_TOOLS.syncWorkspace,
    ) === true;
    if (
      !requestedBotUID
      || !requestedDeviceID
      || !supportsSync
      || !localWorkspaceRevision
      || localSkills.length === 0
      || localSkills.some(skill => Boolean(skill.shareError))
      || syncingWorkspace
    ) return;
    const agentName = botLabel(selectedAgent);
    const confirmed = await feedback.confirm({
      title: `用工作区覆盖“${agentName}”的 Agent 配置？`,
      message: `这是单向覆盖：将把当前运行工作区中的 ${localSkills.length} 个 Skill 完整写入该 Agent 的 BotDefinition。未发布 Skill 会保存为仅该 Bot 可用的私有版本，不会发布到团队能力库；BotDefinition 中不在当前工作区的能力会被移除。`,
      confirmLabel: '确认覆盖',
    });
    if (
      !confirmed
      || requestedBotUID !== selectedBotUIDRef.current
      || requestedDeviceID !== selectedDeviceIDRef.current
    ) return;
    setSyncingWorkspace(true);
    setLocalNotice('');
    setLocalSkillsError('');
    try {
      const result = assertSkillHubDeviceResult(await requestSkillHubDeviceTool({
        deviceId: requestedDeviceID,
        ownerUserId: user?.uid,
        toolName: SKILLHUB_DEVICE_TOOLS.syncWorkspace,
        payload: {
          bot_uid: requestedBotUID,
          workspace_revision: localWorkspaceRevision,
        },
        timeoutMs: 120_000,
      }), {
        toolName: SKILLHUB_DEVICE_TOOLS.syncWorkspace,
        botUID: requestedBotUID,
        workspaceRevision: localWorkspaceRevision,
      });
      if (
        requestedBotUID !== selectedBotUIDRef.current
        || requestedDeviceID !== selectedDeviceIDRef.current
      ) return;
      await Promise.all([
        loadDefinition(requestedBotUID),
        loadLocalWorkspace(requestedBotUID, requestedDeviceID),
      ]);
      if (
        requestedBotUID === selectedBotUIDRef.current
        && requestedDeviceID === selectedDeviceIDRef.current
      ) {
        setLocalNotice(`已用 ${Number(result?.synced_skills || 0)} 个工作区 Skill 覆盖 Agent“${agentName}”的配置；未发布内容保持 Bot 私有。`);
      }
    } catch (error) {
      if (
        requestedBotUID !== selectedBotUIDRef.current
        || requestedDeviceID !== selectedDeviceIDRef.current
      ) return;
      setLocalSkillsError(error?.code === 'WORKSPACE_CHANGED'
        ? '同步前工作区内容发生了变化。已停止写入，请刷新、检查后重新确认。'
        : error?.message || '工作区同步失败，当前 Agent 配置未完成更新。');
      if (error?.code === 'WORKSPACE_CHANGED') {
        await loadLocalWorkspace(requestedBotUID, requestedDeviceID);
      }
    } finally {
      if (requestedBotUID === selectedBotUIDRef.current) setSyncingWorkspace(false);
    }
  }, [feedback, loadDefinition, loadLocalWorkspace, localSkills, localWorkspaceRevision, selectedAgent, syncingWorkspace, user?.uid]);

  useEffect(() => {
    void loadBots();
    // Publisher calibration is independent of browsing. Start both requests
    // together so the catalogue is not held behind a slow profile sync.
    api.syncSkillHubPublisherProfile().catch(() => {});
    searchCatalogue(browseStateRef.current.query || '').catch(() => {});
    loadLibraryLocalSkills().catch(() => {});
    // This endpoint is available to authenticated humans even when the new
    // publication path is disabled. Failure is treated as "legacy only" so an
    // older deployment never receives an unsupported durable request.
    if (typeof api.getSkillHubPublicationCapabilities === 'function') {
      Promise.resolve(api.getSkillHubPublicationCapabilities())
        .then((capabilities) => setPublicationCapabilities(capabilities || null))
        .catch(() => setPublicationCapabilities(null));
    }
  }, [loadBots, loadLibraryLocalSkills, searchCatalogue]);

  useEffect(() => {
    if (!selectedBotUID || selectedAgentIsFriend) {
      devicesRequestRef.current += 1;
      localRequestRef.current += 1;
      selectedDeviceIDRef.current = '';
      devicesRef.current = [];
      setDevices([]);
      setSelectedDeviceID('');
      setRuntimeRouteError('');
      setLoadingDevices(false);
      return;
    }
    loadDevices().catch(() => {});
  }, [loadDevices, selectedAgentIsFriend, selectedBotUID]);

  useEffect(() => {
    loadDefinition(selectedBotUID).catch(() => {});
  }, [loadDefinition, selectedBotUID]);

  useEffect(() => {
    if (isFriendBotUID(bots, selectedBotUID)) {
      localRequestRef.current += 1;
      setLocalSkills([]);
      setLocalWorkspaceRevision('');
      setLocalWorkspaceIncomplete(false);
      setLocalSkillsError('');
      setLoadingLocalSkills(false);
      return;
    }
    loadLocalWorkspace(selectedBotUID, selectedDeviceID).catch(() => {});
  }, [bots, loadLocalWorkspace, selectedBotUID, selectedDeviceID]);

  useEffect(() => installQueue.subscribe(event => {
    if (!event || selectedBotUIDRef.current !== selectedBotUID || selectedAgentIsFriend) return;
    if (event.saved) {
      definitionRequestRef.current += 1;
      setDefinition(event.saved);
      definitionBotUIDRef.current = selectedBotUID;
      setDefinitionBotUID(selectedBotUID);
      setLoadingDefinition(false);
      setDefinitionError('');
    }
    if (event.refresh) void loadDefinition(selectedBotUID);
    if (event.applied && selectedDeviceIDRef.current) void loadLocalWorkspace(selectedBotUID, selectedDeviceIDRef.current);
  }), [installQueue, selectedBotUID, selectedAgentIsFriend, loadDefinition, loadLocalWorkspace]);

  const saveSkills = async (skills, expected = {}) => {
    const requestedBotUID = expected.botUID || selectedBotUIDRef.current;
    const requestedRevision = expected.revision ?? definition.revision;
    if (
      !requestedBotUID
      || selectedAgentIsFriend
      || requestedBotUID !== selectedBotUIDRef.current
      || definitionBotUID !== requestedBotUID
      || loadingDefinition
    ) return { ok: false, stale: true };
    if (saving || installQueue.getSnapshot().busy) return { ok: false, busy: true };
    const requestID = saveRequestRef.current + 1;
    saveRequestRef.current = requestID;
    definitionRequestRef.current += 1;
    setSaving(true);
    setDefinitionError('');
    try {
      const next = await api.updateBotDefinitionSkills(
        requestedBotUID,
        requestedRevision,
        skills,
      );
      if (
        requestID !== saveRequestRef.current
        || requestedBotUID !== selectedBotUIDRef.current
      ) return { ok: false, stale: true };
      recordSkillAdditions(user?.uid, requestedBotUID, definition.skills, Array.isArray(next?.skills) ? next.skills : []);
      setDefinition({
        ...next,
        skills: Array.isArray(next?.skills) ? next.skills : [],
        revision: Number(next?.revision || 0),
      });
      definitionBotUIDRef.current = requestedBotUID;
      setDefinitionBotUID(requestedBotUID);
      const refresh = onRefreshSkillHubUpdateSummary?.();
      refresh?.catch?.(() => {});
      return { ok: true, definition: next };
    } catch (error) {
      if (
        requestID !== saveRequestRef.current
        || requestedBotUID !== selectedBotUIDRef.current
      ) return { ok: false, stale: true };
      if (error?.status === 409) {
        await loadDefinition(requestedBotUID);
        if (
          requestID === saveRequestRef.current
          && requestedBotUID === selectedBotUIDRef.current
        ) setDefinitionError('配置刚刚被其他操作更新，已刷新，请再试一次。');
      } else {
        setDefinitionError(error?.message || '保存 Skills 配置失败');
      }
      return { ok: false, error };
    } finally {
      if (
        requestID === saveRequestRef.current
        && requestedBotUID === selectedBotUIDRef.current
      ) setSaving(false);
    }
  };

  const installSkill = async (skill, { expectedSkillId = '', requireUpdate = false } = {}) => {
    const targetSkillID = String(expectedSkillId || skill?.skillId || '').trim();
    const initiatingBotUID = selectedBotUIDRef.current;
    if (
      !targetSkillID
      || !initiatingBotUID
      || selectedAgentIsFriend
      || definitionBotUID !== initiatingBotUID
      || loadingDefinition
      || saving
      || sharingSkill
      || skillAction
      || skillMutationRef.current
    ) return;
    if (requireUpdate && !isPublicSkillHubEntry(skill, targetSkillID)) {
      setDefinitionError('只能从公开 SkillHub 条目更新当前 Agent 的同一项能力。');
      return;
    }
    const initiatingRevision = definition.revision;
    const initiatingSkills = definition.skills;
    const initiatingDefinitionRequest = definitionRequestRef.current;
    const installedReference = (initiatingSkills || []).find((candidate) => candidate?.skillId === targetSkillID);
    if (requireUpdate && (
      !installedReference
      || String(installedReference.source || 'skillhub').trim().toLowerCase() !== 'skillhub'
      || isPrivateSkillHubReference(targetSkillID)
      || !hasCompleteSkillHubReference(installedReference)
    )) {
      setDefinitionError('当前能力引用不完整或不是公开 SkillHub 能力，已停止更新。');
      return;
    }
    // The same write either adds a new capability or replaces the installed
    // reference with a newer published version. Decide from the definition the
    // save is based on, so the wording cannot drift when a refresh lands first.
    let replacing = Boolean(
      installedReference
      && resolveSkillHubUpdateStatus(installedReference, skill) === 'update'
    );
    // Installing a catalogue entry that only shares a name with an installed
    // capability adds a second same-name ability instead of replacing it, so
    // make that duplicate an explicit choice.
    if (!replacing && !requireUpdate) {
      const sameName = findSameNameInstalledCapability(skill, installedCapabilities);
      if (sameName) {
        const catalogueVersion = formatSkillHubVersion(skill.latestVersion);
        const confirmed = await feedback.confirm({
          title: `已存在同名能力“${skill.displayName || skill.skillId}”`,
          message: `当前 Agent 里已经有一个同名能力（${describeInstalledCapability(sameName)}）。`
            + '继续添加会再装一份，界面上会出现两个同名条目，需要你手动清理旧的那份。'
            + (catalogueVersion
              ? `如果只是想升级到 ${catalogueVersion}，建议先删除本地旧版本。`
              : '如果只是想升级，建议先删除本地旧版本。'),
          confirmLabel: '仍然添加',
        });
        if (!confirmed || initiatingBotUID !== selectedBotUIDRef.current) return;
      }
    }
    // Use an object token rather than a Bot/Skill string. If the user switches
    // away and back while an old request is pending, its cleanup must not clear
    // a newer operation for the same Bot and Skill.
    const operationToken = { botUID: initiatingBotUID, skillID: targetSkillID };
    if (skillMutationRef.current) return;
    skillMutationRef.current = operationToken;
    const agentName = botLabel(selectedAgent);
    setSkillAction({ type: 'add', skillId: targetSkillID, update: replacing || requireUpdate });
    setActionNotice('');
    let resolved = skill;
    try {
      if (!resolved.latestVersion || !isExactHash(resolved.contentHash)) {
        const detail = await api.getSkillHubSkill(targetSkillID);
        resolved = resolveSkillHubEntry(skill, detail);
      }
      if (initiatingBotUID !== selectedBotUIDRef.current || skillMutationRef.current !== operationToken) return;
      if (definitionBotUIDRef.current !== initiatingBotUID || definitionRequestRef.current !== initiatingDefinitionRequest) {
        setDefinitionError('助手配置已刷新，请核对后重新添加能力。');
        return;
      }
      if (
        (requireUpdate && !isPublicSkillHubEntry(resolved, targetSkillID))
        || String(resolved?.skillId || '').trim() !== targetSkillID
      ) {
        const mismatch = new Error('SkillHub 返回了其他或非公开 Skill，已停止更新。');
        mismatch.code = 'skillhub_skill_id_mismatch';
        throw mismatch;
      }
      if (!resolved.latestVersion || !isExactHash(resolved.contentHash)) {
        setDefinitionError('暂时无法取得推荐稳定版本，请稍后重试。');
        return;
      }
      replacing = Boolean(
        installedReference
        && resolveSkillHubUpdateStatus(installedReference, resolved) === 'update',
      );
      if (requireUpdate && !replacing) {
        setDefinitionError('当前 Skill 已经是最新版本，或暂时无法确认可用更新。');
        return;
      }
      const nextRef = {
        source: 'skillhub',
        skillId: targetSkillID,
        version: resolved.latestVersion,
        contentHash: resolved.contentHash,
      };
      const saved = await saveSkills(upsertSkillRef(initiatingSkills, nextRef), {
        botUID: initiatingBotUID,
        revision: initiatingRevision,
      });
      if (saved?.ok && initiatingBotUID === selectedBotUIDRef.current) {
        const installedName = resolved.displayName || resolved.skillId;
        const runtimeApply = await applyDefinitionToRuntime(initiatingBotUID);
        if (initiatingBotUID !== selectedBotUIDRef.current) return;
        const operationLabel = replacing
          ? `已把 Agent“${agentName}”的 ${installedName} 更新到 ${formatSkillHubVersion(resolved.latestVersion)}`
          : `已为 Agent“${agentName}”添加 ${installedName}`;
        setActionNotice(runtimeApply.status === 'applied'
          ? `${operationLabel}。运行环境已应用。`
          : `${operationLabel}。运行环境等待应用，请保持 XiaoBa 在线。`);
      }
    } catch (error) {
      if (
        initiatingBotUID === selectedBotUIDRef.current
        && definitionBotUID === initiatingBotUID
      ) setDefinitionError(error?.message || '保存失败，未更改 Agent 当前配置。');
    } finally {
      if (skillMutationRef.current === operationToken) skillMutationRef.current = '';
      if (initiatingBotUID === selectedBotUIDRef.current && !skillMutationRef.current) setSkillAction(null);
    }
  };

  const updateSkill = async (skillID) => {
    const targetSkillID = String(skillID || '').trim();
    if (
      !targetSkillID
      || selectedAgentIsFriend
      || !definitionReady
      || saving
      || sharingSkill
      || skillAction
      || skillMutationRef.current
    ) return;
    const details = addedSkillPresentationByID.get(targetSkillID)?.details;
    await installSkill(
      details || { skillId: targetSkillID },
      { expectedSkillId: targetSkillID, requireUpdate: true },
    );
  };

  const removeSkill = async (skillID) => {
    if (!skillID || selectedAgentIsFriend || !definitionReady || saving || sharingSkill || skillAction) return;
    const requestedBotUID = selectedBotUIDRef.current;
    const requestedDeviceID = selectedDeviceIDRef.current;
    const agentName = botLabel(selectedAgent);
    const displayedSkill = displaySkills.find(skill => skill.skillId === skillID);
    const exactLocalSkill = addedSkillPresentationByID.get(skillID)?.localDetails;
    const localSkill = exactLocalSkill || resolveLocalSkillForAgentSkill(displayedSkill, localSkills);
    const removesDefinition = Boolean(displayedSkill?.formal);
    const removesLocal = Boolean(localSkill?.localSkillId);
    const localReference = localSkill?.skillHub?.reference;
    const localVersionMismatch = removesLocal
      && Boolean(displayedSkill?.version && localReference?.version)
      && (String(displayedSkill.version) !== String(localReference.version)
        || String(displayedSkill?.contentHash || '').toLowerCase() !== String(localReference?.contentHash || '').toLowerCase());
    const selectedDevice = devices.find(device => String(device?.deviceId || '') === requestedDeviceID);
    const supportsLocalDelete = selectedDevice?.capabilities?.includes(SKILLHUB_DEVICE_TOOLS.delete) === true;
    const skillName = addedSkillPresentationByID.get(skillID)?.label || localSkill?.name || skillID;
    if (removesLocal && (!requestedDeviceID || !supportsLocalDelete)) {
      setDefinitionError('当前 XiaoBa 运行环境尚不支持带备份删除，请更新到最新 main 并重启后再试。');
      return;
    }
    const confirmed = await feedback.confirm({
      title: removesLocal
        ? `删除“${skillName}”的本地能力？`
        : `从“${agentName}”移除“${skillName}”？`,
      message: removesLocal
        ? removesDefinition
          ? `将从 Agent“${agentName}”移除此能力，并删除其当前运行工作区中的${localVersionMismatch ? '旧版本 ' : ''}Skill 文件。XiaoBa 会先保留 30 天备份（当前需管理员恢复）；SkillHub 中的团队版本不会被删除。`
          : `将删除当前运行工作区中的${localVersionMismatch ? '旧版本 ' : ''}Skill 文件。XiaoBa 会先保留 30 天备份（当前需管理员恢复）；SkillHub 中的团队版本不会被删除。`
        : '该 Agent 将无法继续调用此能力。技能本身不会从 SkillHub 删除。',
      confirmLabel: removesLocal ? '确认删除并备份' : '从 Agent 移除',
      tone: 'danger',
    });
    if (!confirmed || requestedBotUID !== selectedBotUIDRef.current) return;
    setSkillAction({ type: 'remove', skillId: skillID });
    setActionNotice('');
    setDefinitionError('');
    let definitionRemoved = false;
    let deletionHasRecovery = false;
    try {
      if (removesDefinition) {
        const saved = await saveSkills(definition.skills.filter((skill) => skill.skillId !== skillID));
        if (!saved?.ok) return;
        definitionRemoved = true;
      }
      if (removesLocal) {
        const deletion = assertSkillHubDeviceResult(await requestSkillHubDeviceTool({
          deviceId: requestedDeviceID,
          ownerUserId: user?.uid,
          toolName: SKILLHUB_DEVICE_TOOLS.delete,
          payload: {
            bot_uid: requestedBotUID,
            local_skill_id: localSkill.localSkillId,
          },
          timeoutMs: 30_000,
        }), {
          toolName: SKILLHUB_DEVICE_TOOLS.delete,
          botUID: requestedBotUID,
          localSkillID: localSkill.localSkillId,
        });
        await loadLocalWorkspace(requestedBotUID, requestedDeviceID);
        if (requestedBotUID === selectedBotUIDRef.current && deletion?.backup_expires_at) {
          deletionHasRecovery = true;
          setActionNotice(`已删除 ${skillName}，并保留 30 天备份（当前需管理员恢复）${definitionRemoved ? `；同时已从 Agent“${agentName}”移除` : ''}。`);
        }
      }
      if (requestedBotUID === selectedBotUIDRef.current) {
        if (removesLocal && !deletionHasRecovery) {
          setActionNotice(`已删除 ${skillName} 的工作区 Skill${definitionRemoved ? `，并从 Agent“${agentName}”移除` : ''}。`);
        } else if (!removesLocal) {
          setActionNotice(`已从 Agent“${agentName}”移除 ${skillName}，不会影响其他 Agent。`);
        }
      }
    } catch (error) {
      if (requestedBotUID !== selectedBotUIDRef.current) return;
      setDefinitionError(definitionRemoved
        ? `已从 Agent“${agentName}”移除 ${skillName}，但本地 Skill 删除失败：${error?.message || '请刷新后重试删除本地能力。'}`
        : error?.message || '删除本地能力失败，未更改 Agent 当前配置。');
      if (removesLocal) await loadLocalWorkspace(requestedBotUID, requestedDeviceID);
    } finally {
      if (requestedBotUID === selectedBotUIDRef.current) setSkillAction(null);
    }
  };

  const loadPublicationReport = async (skill) => {
    if (selectedAgentIsFriend || !shouldUseDurablePublicationUI(publicationCapabilities)) return;
    const botUID = selectedBotUIDRef.current;
    const deviceID = selectedDeviceIDRef.current;
    const key = publicationReportStorageKey(user?.uid, deviceID, botUID, skill);
    const saved = publicationReports[key];
    if (!saved?.entryRequestId || saved.loading) return;
    const observationGeneration = publicationObservationRef.current;
    const workspaceRequest = localRequestRef.current;
    const request = {};
    publicationReportRequestsRef.current.set(key, request);
    // Rereading is also a recovery path for an invalidated handoff. A late
    // handoff must neither hold the buttons busy nor overwrite this new read.
    if (publicationRepairRef.current?.key === key) publicationRepairRef.current = null;
    const isCurrent = () => publicationReportRequestsRef.current.get(key) === request
      && observationGeneration === publicationObservationRef.current
      && workspaceRequest === localRequestRef.current
      && botUID === selectedBotUIDRef.current && deviceID === selectedDeviceIDRef.current;
    const reading = { ...saved, repairing: false, repairError: '' };
    setPublicationReports(current => ({ ...current, [key]: { ...reading, loading: true, error: '' } }));
    try {
      const response = await api.getSkillHubPublicationValidationReport(saved.entryRequestId);
      const report = normalizePublicationReport(response, saved.entryRequestId);
      if (!isCurrent()) return;
      setPublicationReports(current => ({ ...current, [key]: { ...reading, ...report, loading: false, error: '' } }));
    } catch (error) {
      if (!isCurrent()) return;
      // A transport or authority failure is not a new validation rejection.
      // Drop previously read details instead of presenting stale evidence.
      setPublicationReports(current => ({ ...current, [key]: {
        entryRequestId: saved.entryRequestId, skillName: saved.skillName,
        failureCode: saved.failureCode, failureStage: saved.failureStage,
        loading: false,
        error: error?.status === 404 ? '尚无可读取的云端校验报告，或当前账号无法读取。'
          : '暂时无法读取发布报告，请稍后重试。',
      } }));
    } finally {
      if (publicationReportRequestsRef.current.get(key) === request) {
        const invalidated = !isCurrent();
        setPublicationReports(current => current[key]?.entryRequestId === saved.entryRequestId && current[key].loading
          ? { ...current, [key]: { ...current[key], loading: false,
            ...(invalidated ? { error: '工作区已变化，请重新读取发布报告。' } : {}) } } : current);
        publicationReportRequestsRef.current.delete(key);
      }
    }
  };

  const repairPublication = async (skill) => {
    if (!onStartPublicationRepair || selectedAgentIsFriend || !selectedAgent
      || !shouldUseDurablePublicationUI(publicationCapabilities) || publicationRepairRef.current) return;
    const botUID = selectedBotUIDRef.current;
    const deviceID = selectedDeviceIDRef.current;
    const key = publicationReportStorageKey(user?.uid, deviceID, botUID, skill);
    const saved = publicationReports[key];
    if (!saved || saved.outcome !== 'rejected' || saved.loading || saved.error) return;
    const token = getToken();
    const authRevision = getAuthRevision();
    const observation = publicationObservationRef.current;
    const workspaceRequest = localRequestRef.current;
    const request = { key };
    const isCurrent = () => publicationRepairRef.current === request
      && isCurrentAuthSession(token, authRevision)
      && observation === publicationObservationRef.current && workspaceRequest === localRequestRef.current
      && botUID === selectedBotUIDRef.current && deviceID === selectedDeviceIDRef.current;
    publicationRepairRef.current = request;
    setPublicationReports(current => ({ ...current, [key]: { ...saved, repairing: true, repairError: '' } }));
    try {
      await onStartPublicationRepair({ agent: selectedAgent, entryRequestId: saved.entryRequestId, isCurrent });
    } catch {
      if (isCurrent()) setPublicationReports(current => ({ ...current, [key]: {
        ...saved, repairing: false, repairError: '无法创建修复对话，请重新读取报告并确认当前仍拥有该 Bot。',
      } }));
    } finally {
      if (publicationRepairRef.current === request) {
        const invalidated = !isCurrent();
        setPublicationReports(current => current[key]?.entryRequestId === saved.entryRequestId && current[key].repairing
          ? { ...current, [key]: { ...current[key], repairing: false,
            ...(invalidated ? { repairError: '工作区或会话已变化，创建修复对话已中止，请重试。' } : {}) } } : current);
        publicationRepairRef.current = null;
      }
    }
  };

  const shareLocalSkill = async (localSkill) => {
    const requestedBotUID = selectedBotUIDRef.current;
    const requestedDeviceID = selectedDeviceID;
    if (!requestedBotUID || selectedAgentIsFriend || !requestedDeviceID || !definitionReady || saving || sharingSkill) return;
    const observationGeneration = ++publicationObservationRef.current;
    const isCurrentObservation = () => publicationObservationRef.current === observationGeneration;
    const requestedRevision = definition.revision;
    const requestedSkills = definition.skills;
    setSharingSkill(localSkill.name);
    const reportKey = publicationReportStorageKey(user?.uid, requestedDeviceID, requestedBotUID, localSkill);
    writePublicationReportHint(reportKey, null);
    setPublicationReports((current) => {
      const next = { ...current };
      delete next[reportKey];
      return next;
    });
    setLocalSkillsError('');
    setLocalNotice('');
    let uploaded = false;
    let bound = false;
    try {
      const sharePayload = {
        bot_uid: requestedBotUID,
        local_skill_id: localSkill.localSkillId,
        skill_name: localSkill.name,
      };
      // The server-side durable admission flag is intentionally independent
      // from this button. Until the final publish-and-bind contract exists,
      // only an explicit UI rollout flag may expose the staged observer; this
      // prevents a backend capability flip from changing the button's
      // established "publish and add to Agent" semantics.
      const useDurablePublication = shouldUseDurablePublicationUI(publicationCapabilities);
      if (useDurablePublication) {
        // Durable admission is intentionally a separate protocol. Once the
        // server advertises it, a timeout/rejection must remain visible to the
        // user; silently switching to the legacy one-shot publisher could
        // create a second task and lose the original audit trail.
        // New publication selectors intentionally differ from the legacy
        // local_skill_id and the whole-list workspace_revision. Only the
        // Runtime's per-Skill descriptor can be resolved by sourceProbe.v1.
        const publicationSource = localSkill.publication_source;
        const sourceGeneration = String(publicationSource?.workspace_generation || '');
        const sourceID = String(publicationSource?.local_skill_id || '');
        if (!/^pubsrc-[a-f0-9]{48}$/.test(sourceID) || !/^[a-f0-9]{64}$/.test(sourceGeneration)) {
          throw new Error('当前 Skill 没有可核验的发布来源，请确认 XiaoBa 支持发布来源核验并刷新工作区后重试。');
        }
        const requestStorageKey = publicationRequestStorageKey(user?.uid, requestedDeviceID, requestedBotUID, localSkill.localSkillId);
        let admitted;
        const savedRequest = readStoredPublicationRequest(requestStorageKey);
        const sameWorkspaceRequest = savedRequest?.sourceGeneration === sourceGeneration;
        if (savedRequest && !sameWorkspaceRequest) {
          // A changed source is a new candidate. Never replay an older
          // idempotency key against the new bytes.
          writeStoredPublicationRequest(requestStorageKey, null);
        }
        if (sameWorkspaceRequest) {
          try {
            const recovered = await api.getSkillHubPublicationEntryByRequest(savedRequest.requestId);
            const recoveredEntry = readRecoveredPublicationEntry(recovered, requestedBotUID);
            if (recoveredEntry.state === 'cancelled') {
              // A cancelled entry is terminal and cannot be revived by a
              // retry. Drop only this recovery hint, then create a fresh
              // idempotency key for the new user action.
              clearStoredPublicationRequest(requestStorageKey, savedRequest.requestId);
            } else {
              admitted = { entry_request_id: recoveredEntry.entryRequestId };
            }
          } catch (recoveryError) {
            if (recoveryError?.status !== 404) throw recoveryError;
            clearStoredPublicationRequest(requestStorageKey, savedRequest.requestId);
          }
        }
        const requestID = admitted
          ? savedRequest.requestId
          : newSkillHubPublicationRequestID();
        if (!admitted) {
          writeStoredPublicationRequest(requestStorageKey, {
            requestId: requestID,
            sourceGeneration,
          });
          admitted = assertSkillHubPublicationAdmission(await requestSkillHubDeviceTool({
            deviceId: requestedDeviceID,
            ownerUserId: user?.uid,
            toolName: SKILLHUB_DEVICE_TOOLS.publicationCreateEntry,
            requestId: requestID,
            payload: {
              bot_uid: requestedBotUID,
              local_skill_id: sourceID,
              workspace_generation: sourceGeneration,
            },
            timeoutMs: 30_000,
          }), requestedBotUID);
        }
        const entryRequestId = String(
          admitted?.entry_request_id || admitted?.entryRequestId || '',
        ).trim();
        if (!entryRequestId) throw new Error('SkillHub 没有返回持久发布请求标识。');
        writeStoredPublicationRequest(requestStorageKey, {
          requestId: requestID,
          sourceGeneration,
        });
        if (requestedBotUID !== selectedBotUIDRef.current) return;
        setLocalNotice(`“${localSkill.name}”已持久受理，正在等待运行环境检查；完成后仍需继续确认发布与添加到 Agent。`);
        const useHumanCommit = shouldUseDurablePublicationCommitUI(publicationCapabilities);
        const finishHumanCommit = async () => {
          const planRequest = async (confirmVersionPublish) => api.planSkillHubPublicationCommit(
            entryRequestId, confirmVersionPublish,
          );
          let plan;
          try {
            plan = await planRequest(false);
          } catch (error) {
            if (skillHubPublicationErrorCode(error) !== 'publication.version_confirmation_required') throw error;
            const confirmedVersion = await feedback.confirm({
              title: `确认发布“${localSkill.name}”的新版本？`,
              message: 'SkillHub 检测到这会创建或覆盖一个新版本。确认后才会继续最终发布。',
              confirmLabel: '确认新版本',
              cancelLabel: '稍后处理',
            });
            if (!confirmedVersion) {
              setLocalNotice(`“${localSkill.name}”已通过校验，发布受理仍保留；你可以稍后继续确认。`);
              return false;
            }
            plan = await planRequest(true);
          }
          const planData = plan?.plan || {};
          const planSkillID = String(planData.skillId || planData.skill_id || '').trim();
          const planVersion = String(planData.version || '').trim();
          const confirmationKey = String(planData.confirmationKey || '').trim();
          if (!planSkillID || !planVersion || !/^[a-f0-9]{64}$/.test(confirmationKey)) {
            throw new Error('SkillHub 没有返回可确认的最终发布计划。');
          }
          const confirmed = await feedback.confirm({
            title: `确认发布“${localSkill.name}”？`,
            message: `将发布 ${planSkillID} ${planVersion}，并在成功后添加到当前 Agent。`,
            confirmLabel: '确认发布并添加',
            cancelLabel: '稍后处理',
          });
          if (!confirmed) {
            setLocalNotice(`“${localSkill.name}”已通过校验，发布受理仍保留；你可以稍后继续确认。`);
            return false;
          }
          const accepted = await api.confirmSkillHubPublicationCommit(entryRequestId, confirmationKey);
          if (String(accepted?.state || '') !== 'commit_accepted') {
            throw new Error('SkillHub 没有确认最终发布请求。');
          }
          setLocalNotice(`“${localSkill.name}”已确认发布，正在等待云端完成…`);
          const status = await waitForSkillHubPublicationCommitStatus({
            entryRequestId,
            isCurrent: isCurrentObservation,
          });
          if (!status) return false;
          if (status.state === 'waiting') {
            if (!isCurrentObservation()) return false;
            setLocalSkillsError('最终发布仍在处理中，受理记录已保留；请刷新后继续查看。');
            return false;
          }
          if (status.state !== 'published') {
            throw new Error(`最终发布未完成（${status.response?.errorCode || status.state}）。`);
          }
          const result = status.response?.result;
          const resultSkillID = String(result?.skillId || '').trim();
          const resultVersion = String(result?.version || '').trim();
          if (resultSkillID !== planSkillID || resultVersion !== planVersion
            || !/^pkg_[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(String(result?.packageId || ''))
            || !/^[a-f0-9]{64}$/.test(String(result?.checksumSha256 || ''))
            || !String(result?.publishedAt || '').trim()) {
            throw new Error('SkillHub 返回的最终发布结果不完整，已停止自动绑定。');
          }
          const published = await api.getSkillHubVersion(resultSkillID, resultVersion);
          const version = published?.version || published;
          const contentHash = String(version?.contentHash || version?.content_hash || '').trim().toLowerCase();
          if (!contentHash) throw new Error('SkillHub 没有返回已发布版本的内容指纹，已停止自动绑定。');
          const saved = await saveSkills(upsertSkillRef(requestedSkills, {
            source: 'skillhub', skillId: resultSkillID, version: resultVersion, contentHash,
          }, localSkill.skillHub?.reference?.skillId), { botUID: requestedBotUID, revision: requestedRevision });
          if (!saved?.ok) throw new Error('Skill 已发布，但添加到当前 Agent 失败，请刷新后重试。');
          bound = true;
          const finalized = await requestSkillHubDeviceTool({
            deviceId: requestedDeviceID, ownerUserId: user?.uid,
            toolName: SKILLHUB_DEVICE_TOOLS.finalize,
            payload: {
              bot_uid: requestedBotUID, local_skill_id: localSkill.localSkillId,
              skill_name: localSkill.name, skill_id: resultSkillID, version: resultVersion,
              content_hash: contentHash, uploaded_at: result.publishedAt,
            }, timeoutMs: 120_000,
          });
          assertSkillHubDeviceResult(finalized, {
            toolName: SKILLHUB_DEVICE_TOOLS.finalize, botUID: requestedBotUID,
            reference: { skillId: resultSkillID, version: resultVersion, contentHash },
          });
          clearStoredPublicationRequest(requestStorageKey, requestID);
          await Promise.all([searchCatalogue(query), loadLocalWorkspace(requestedBotUID, requestedDeviceID)]);
          setLocalNotice(`“${localSkill.name}”已发布到团队，并添加到当前 Agent。`);
          return true;
        };
        // The admission response is the only synchronous result. Continue
        // observing in the background so leaving the page cannot create a
        // duplicate publication or make the request appear to have failed.
        void waitForSkillHubPublicationSource({ entryRequestId, isCurrent: isCurrentObservation }).then((observation) => {
          if (!observation || !isCurrentObservation()) return;
          const rejected = observation.report?.validation?.outcome === 'rejected';
          if (['needs_user_action', 'cancelled'].includes(observation.stage) || rejected) {
            clearStoredPublicationRequest(requestStorageKey, requestID);
          }
          if (requestedBotUID !== selectedBotUIDRef.current) return;
          const savePublicationReport = (report, fallback = {}) => {
            let normalized = { entryRequestId };
            if (report) {
              try { normalized = normalizePublicationReport(report, entryRequestId); }
              catch { normalized.error = '发布报告暂时无法展示，请重试读取。'; }
            }
            writePublicationReportHint(reportKey, entryRequestId);
            setPublicationReports((current) => ({
              ...current,
              [reportKey]: {
                ...normalized,
                ...fallback,
                skillName: localSkill.displayName || localSkill.name,
              },
            }));
          };
          if (observation.stage === 'needs_user_action') {
            setLocalNotice('');
            const code = observation.captureStatus?.captureStatus?.code
              || observation.captureStatus?.capture_status?.code
              || observation.sourceStatus?.code || observation.report?.validation?.issues?.[0]?.code;
            setLocalSkillsError(code
              ? `发布请求需要处理（${code}）。请打开发布详情查看报告。`
              : '发布请求需要处理，请打开发布详情查看报告。');
            savePublicationReport(observation.report, {
              failureCode: code,
              failureStage: observation.captureStatus ? 'capture' : 'source',
            });
          } else if (observation.stage === 'cancelled') {
            setLocalNotice('');
            setLocalSkillsError('发布请求已取消，可以重新发起发布。');
          } else if (observation.stage === 'report') {
            const validation = observation.report?.validation;
            if (validation?.outcome === 'rejected') {
              setLocalNotice('');
              const code = validation.issues?.[0]?.code || 'publication.validation_rejected';
              setLocalSkillsError(`发布校验未通过（${code}）。请打开发布详情查看报告。`);
              savePublicationReport(observation.report, { outcome: 'rejected' });
            } else if (validation?.outcome === 'passed') {
              if (useHumanCommit) {
                void finishHumanCommit().catch((error) => {
                  if (!isCurrentObservation()) return;
                  setLocalNotice('');
                  setLocalSkillsError(error?.message || '最终发布失败，受理记录仍可恢复。');
                });
              } else {
                setLocalNotice(`“${localSkill.name}”已通过 SkillHub 发布校验，等待最终发布结果。`);
              }
            }
          } else if (observation.stage === 'verified') {
            const cloudState = observation.cloudStatus?.cloudStatus?.executionState
              || observation.cloudStatus?.cloud_status?.executionState
              || observation.cloudStatus?.cloudStatus?.stage
              || observation.cloudStatus?.cloud_status?.stage;
            setLocalNotice(cloudState
              ? `“${localSkill.name}”的来源已核验，云端状态：${cloudState}；仍需继续确认发布与添加到 Agent。`
              : `“${localSkill.name}”的来源已核验，仍需继续确认发布与添加到 Agent。`);
          } else if (observation.stage === 'waiting') {
            setLocalNotice('');
            setLocalSkillsError('发布请求已持久保存，但当前页面轮询已结束。请刷新后继续查看状态，不会重复创建任务。');
          }
        }).catch(() => {});
        return;
      }
      let shared = assertSkillHubDeviceResult(await requestSkillHubDeviceTool({
        deviceId: requestedDeviceID,
        ownerUserId: user?.uid,
        toolName: SKILLHUB_DEVICE_TOOLS.share,
        payload: sharePayload,
        timeoutMs: 90_000,
      }), { toolName: SKILLHUB_DEVICE_TOOLS.share, botUID: requestedBotUID });
      if (shared?.requiresConfirmation || shared?.requires_confirmation) {
        const confirmed = await feedback.confirm({
          title: `发布“${localSkill.name}”的新版本？`,
          message: 'SkillHub 已存在同名能力。确认后会将当前本地内容发布为新版本，并更新当前 Agent 的能力引用。',
          confirmLabel: '发布新版本',
          cancelLabel: '取消',
        });
        if (!confirmed) return;
        if (requestedBotUID !== selectedBotUIDRef.current) return;
        shared = assertSkillHubDeviceResult(await requestSkillHubDeviceTool({
          deviceId: requestedDeviceID,
          ownerUserId: user?.uid,
          toolName: SKILLHUB_DEVICE_TOOLS.share,
          payload: { ...sharePayload, confirm_publish: true },
          timeoutMs: 90_000,
        }), { toolName: SKILLHUB_DEVICE_TOOLS.share, botUID: requestedBotUID });
        if (shared?.requiresConfirmation || shared?.requires_confirmation) {
          throw new Error('SkillHub 未接受本次新版本发布确认，请稍后重试。');
        }
      }
      uploaded = true;
      const sharedSkillID = String(shared?.skill?.id || '').trim();
      if (!sharedSkillID) throw new Error('SkillHub 没有返回已分享 Skill 的标识。');
      const resolved = await waitForPublishedSkillHubEntry({
        skillId: sharedSkillID,
        shared,
      });
      const sharedMetadata = resolveSharedSkillHubMetadata(shared, resolved);
      if (
        !sharedMetadata.author
        || !sharedMetadata.version
        || !sharedMetadata.uploadedAt
        || sharedMetadata.version !== resolved.latestVersion
      ) {
        throw new Error('SkillHub 没有返回本地对齐所需的作者、版本和上传时间，已停止自动绑定。');
      }
      if (requestedBotUID !== selectedBotUIDRef.current) return;
      const saved = await saveSkills(upsertSkillRef(requestedSkills, {
        source: 'skillhub',
        skillId: sharedSkillID,
        version: resolved.latestVersion,
        contentHash: resolved.contentHash,
      }, localSkill.skillHub?.reference?.skillId), {
        botUID: requestedBotUID,
        revision: requestedRevision,
      });
      if (!saved?.ok) {
        throw new Error('能力已发布到团队，但添加到当前 Agent 失败，请刷新 Agent 能力后重试。');
      }
      bound = true;
      try {
        const finalized = await requestSkillHubDeviceTool({
          deviceId: requestedDeviceID,
          ownerUserId: user?.uid,
          toolName: SKILLHUB_DEVICE_TOOLS.finalize,
          payload: {
            bot_uid: requestedBotUID,
            local_skill_id: localSkill.localSkillId,
            skill_name: localSkill.name,
            skill_id: sharedSkillID,
            version: resolved.latestVersion,
            content_hash: resolved.contentHash,
            author: sharedMetadata.author,
            uploaded_at: sharedMetadata.uploadedAt,
          },
          timeoutMs: 120_000,
        });
        assertSkillHubDeviceResult(finalized, {
          toolName: SKILLHUB_DEVICE_TOOLS.finalize,
          botUID: requestedBotUID,
          reference: {
            skillId: sharedSkillID,
            version: resolved.latestVersion,
            contentHash: resolved.contentHash,
          },
        });
      } catch (finalizeError) {
        throw new Error(`Skill 已分享并绑定当前 Bot，但本地工作区暂未完成对齐：${finalizeError?.message || '请稍后刷新'}`);
      }
      if (requestedBotUID !== selectedBotUIDRef.current) return;
      await Promise.all([
        searchCatalogue(query),
        loadLocalWorkspace(requestedBotUID, requestedDeviceID),
      ]);
      if (requestedBotUID !== selectedBotUIDRef.current) return;
      setLocalNotice(`“${localSkill.name}”已发布到团队，并添加到当前 Agent。`);
    } catch (error) {
      if (requestedBotUID === selectedBotUIDRef.current) {
        if (bound) {
          setLocalSkillsError(error?.message || 'Skill 已分享并绑定当前 Bot，但本地工作区暂未完成对齐。');
          return;
        }
        if (uploaded) {
          setLocalSkillsError('能力已发布到团队，但暂未添加到当前 Agent，请刷新后重试。');
          return;
        }
        setLocalSkillsError(error?.message || '发布自定义能力失败');
      }
    } finally {
      if (requestedBotUID === selectedBotUIDRef.current) setSharingSkill('');
    }
  };

  const syncLocalLibrarySkill = async (skill) => {
    const requestedBotUID = selectedBotUIDRef.current;
    if (!requestedBotUID || !definitionReady || saving || sharingSkill) return;
    const requestedRevision = definition.revision;
    const requestedSkills = definition.skills;
    const localName = skill.localSkillId || skill.displayName;
    setSharingSkill(localName);
    setLibraryLocalError('');
    setActionNotice('');
    let synced = false;
    try {
      let shared = await api.shareLocalSkill(localName, '', user?.uid);
      if (shared?.requiresConfirmation || shared?.requires_confirmation) {
        const confirmed = await feedback.confirm({
          title: `更新“${skill.displayName}”？`,
          message: '你的账号中已有这个能力。继续后会把本机内容同步为新版本。',
          confirmLabel: '继续同步',
        });
        if (!confirmed || requestedBotUID !== selectedBotUIDRef.current) return;
        shared = await api.shareLocalSkill(localName, '', user?.uid, { confirmPublish: true });
        if (shared?.requiresConfirmation || shared?.requires_confirmation) {
          throw new Error('SkillHub 未接受本次同步确认，请稍后重试。');
        }
      }
      const sharedSkillID = String(
        shared?.skill?.id
        || shared?.skill?.skillId
        || shared?.skill?.skill_id
        || shared?.upload?.skillId
        || shared?.upload?.skill_id
        || shared?.submission?.normalizedManifest?.id
        || '',
      ).trim();
      if (!sharedSkillID) throw new Error('SkillHub 没有返回已同步能力的标识。');
      const resolved = await waitForPublishedSkillHubEntry({ skillId: sharedSkillID, shared });
      synced = true;
      if (requestedBotUID !== selectedBotUIDRef.current) return;
      const saved = await saveSkills(upsertSkillRef(requestedSkills, {
        source: 'skillhub',
        skillId: sharedSkillID,
        version: resolved.latestVersion,
        contentHash: resolved.contentHash,
      }, skill.cloudSkillId), {
        botUID: requestedBotUID,
        revision: requestedRevision,
      });
      if (!saved?.ok) throw new Error('当前 Agent 的能力配置暂时无法更新。');
      await Promise.all([loadLibraryLocalSkills(), searchCatalogue(query)]);
      if (requestedBotUID === selectedBotUIDRef.current) {
        setActionNotice(`已同步并为 Agent“${botLabel(selectedAgent)}”添加 ${skill.displayName}。`);
      }
    } catch (error) {
      if (requestedBotUID === selectedBotUIDRef.current) {
        setLibraryLocalError(synced
          ? `“${skill.displayName}”已同步到你的账号，但未添加到当前 Agent。${error?.message || '请稍后再次点击添加。'}`
          : `“${skill.displayName}”同步失败，尚未添加到当前 Agent。${error?.message || '请检查连接后再次点击添加。'}`);
      }
    } finally {
      if (requestedBotUID === selectedBotUIDRef.current) setSharingSkill('');
    }
  };

  const queueAdditions = async skills => {
    const botUID = selectedBotUID;
    if (!botUID || !definitionReady || selectedAgentIsFriend || saving || sharingSkill
      || skillAction || syncingWorkspace || skillMutationRef.current) return false;
    const pending = installQueue.getSnapshot().items.filter(item => item.state !== 'failed' && item.state !== 'done');
    const candidates = [...installedCapabilities, ...pending];
    const conflicts = [];
    for (const skill of skills) {
      const match = findSameNameInstalledCapability(skill, candidates);
      if (match) conflicts.push(`“${skill.displayName || skill.skillId}”（${describeInstalledCapability(match)}）`);
      candidates.push(skill);
    }
    const token = getToken();
    const authRevision = getAuthRevision();
    if (conflicts.length) {
      const version = skills.length === 1 && formatSkillHubVersion(skills[0].latestVersion);
      const confirmed = await feedback.confirm({
        title: `已存在同名能力${conflicts.length === 1 ? conflicts[0].split('（')[0] : ''}`,
        message: `已有同名能力：${conflicts.join('、')}。继续添加会再装一份，界面上会出现两个同名条目，需要你手动清理旧的那份。如果只是想升级${version ? `到 ${version}` : ''}，建议先删除本地旧版本。`,
        confirmLabel: '仍然添加',
      });
      if (!confirmed) return false;
    }
    if (selectedBotUIDRef.current !== botUID || !isCurrentAuthSession(token, authRevision)) return false;
    const device = devicesRef.current.find(item => String(item.deviceId) === selectedDeviceIDRef.current);
    const agentName = botLabel(selectedAgent);
    setActionNotice('');
    setDefinitionError('');
    installQueue.enqueue(skills, {
      botUID, ownerUID: user.uid, definition, delay: installQueues && skills.length === 1 ? 350 : 0,
      targetUnchanged: () => selectedBotUIDRef.current === botUID,
      apply: () => device ? applyDefinitionToRuntime(botUID, device) : Promise.resolve({ status: 'unavailable' }),
      onSaved: onRefreshSkillHubUpdateSummary,
      onFinish: items => {
        const done = items.filter(item => item.state === 'done').length;
        feedback.notify({ message: done === items.length
          ? `${agentName} 已添加 ${done} 项能力，运行环境已应用。`
          : `${agentName} 有 ${items.length - done} 项能力尚未生效，请返回 SkillHub 查看。` });
      },
    });
    return true;
  };

  const installLibrarySkill = async (skill) => {
    setLibraryLocalError('');
    if (canQueueSkill(skill) && !installedByID.has(skill.skillId)) {
      return queueAdditions([skill]);
    }
    if (installQueue.getSnapshot().busy) return;
    if (!skill?.isLocalSkill) {
      await installSkill(skill);
      return;
    }
    if (skill.canBind) {
      await installSkill(skill);
      return;
    }
    const localSkill = skill.localSkill;
    if (!localSkill?.canShare || localSkill?.source === 'system') {
      setLibraryLocalError(`“${skill.displayName}”暂时不能同步，因此还不能添加到当前 Agent。`);
      return;
    }
    const requestedBotUID = selectedBotUIDRef.current;
    const confirmed = await feedback.confirm({
      title: `添加“${skill.displayName}”？`,
      message: '此能力目前只在本机。添加到 Agent 前，需要同步到你的账号。',
      confirmLabel: '继续添加',
    });
    if (!confirmed || requestedBotUID !== selectedBotUIDRef.current) return;
    await syncLocalLibrarySkill(skill);
  };

  const loadSkillHistory = useCallback(async (historyBotUID, skill, { beforeRevisionNumber = 0 } = {}) => {
    const botUID = String(historyBotUID || '').trim();
    const skillID = String(skill?.skillId || '').trim();
    if (!botUID || !skillID || skill?.localOnly) return { versions: [], nextBeforeRevisionNumber: 0 };
    const privateReference = isPrivateSkillHubReference(skillID);
    if (privateReference) {
      const response = await api.getAgentSkillVersions(botUID, skillID, {
        limit: 20,
        beforeRevision: beforeRevisionNumber,
      });
      return normalizeSkillVersionHistory(response, {
        currentVersion: skill?.version,
        privateReference: true,
      });
    }
    const response = await api.getSkillHubVersions(skillID);
    return normalizeSkillVersionHistory(response, {
      currentVersion: skill?.version,
      privateReference: false,
    });
  }, []);

  return <MarketplaceProvider key={user?.uid || ''} browseStateRef={browseStateRef}><SkillHubContent
    tourStep={tourStep} onTourStep={onTourStep} onTourFinish={onTourFinish}
    browseStateRef={browseStateRef}
    embedded={embedded}
    qingjian={qingjian}
    agentPickerContainer={agentPickerContainer}
    gallerySearchContainer={gallerySearchContainer}
    onRegisterNavigation={onRegisterNavigation}
    actionNotice={actionNotice}
    installs={installs}
    onQueueAdditions={queueAdditions}
    onDismissInstalls={installQueue.dismiss}
    onRetryApply={async () => {
      if (!definitionReady || installQueue.getSnapshot().busy || saving || skillAction || sharingSkill || syncingWorkspace || selectedAgentIsFriend) return;
      const botUID = selectedBotUID;
      setSkillAction({ type: 'apply' });
      const result = await applyDefinitionToRuntime(botUID);
      if (botUID !== selectedBotUIDRef.current) return;
      setSkillAction(null);
      if (result.status === 'applied') installQueue.confirmApplied(definition.skills.map(skill => skill.skillId));
      setActionNotice(result.status === 'applied' ? '运行环境已应用。' : '运行环境等待应用，请检查 XiaoBa 连接。');
    }}
    activeSection={activeSection}
    addedSkillQuery={addedSkillQuery}
    addedSkillPresentationByID={addedSkillPresentationByID}
    agentOptions={agentOptions}
    catalogue={catalogue}
    categoryOwnerUID={user?.uid}
    catalogueByID={catalogueByID}
    catalogueError={catalogueError}
    definition={{ ...definition, skills: displaySkills }}
    definitionError={definitionError}
    definitionReady={definitionReady}
    devices={devices}
    installedByID={installedByID}
    isLocalSkillShared={isLocalSkillShared}
    isLocalEnabled={!selectedAgentIsFriend}
    isReadOnly={selectedAgentIsFriend}
    loadingBots={loadingBots}
    botsError={botsError}
    onRetryBots={loadBots}
    loadingCatalogue={loadingCatalogue}
    loadingDefinition={loadingDefinition}
    loadingDevices={loadingDevices}
    loadingLocalSkills={loadingLocalSkills}
    loadingLibraryLocalSkills={loadingLibraryLocalSkills}
    libraryLocalError={libraryLocalError}
    onRetryLocalSkills={loadLibraryLocalSkills}
    localNotice={localNotice}
    localSkills={localSkills}
    publicationReports={visiblePublicationReports}
    onLoadPublicationReport={loadPublicationReport}
    onRepairPublication={onStartPublicationRepair ? repairPublication : undefined}
    localSkillsError={localSkillsError}
    localWorkspaceRevision={localWorkspaceRevision}
    runtimeRouteError={runtimeRouteError}
    runtimeWorkspaceKnown={runtimeWorkspaceKnown}
    localWorkspaceIncomplete={localWorkspaceIncomplete}
    onChangeSection={(section) => {
      setActiveSection(section);
      if (!embedded && section === 'added') {
        setAddedSkillQuery('');
      }
    }}
    onAddedSkillQuery={setAddedSkillQuery}
    onRefreshSkillHubUpdateSummary={onRefreshSkillHubUpdateSummary}
    librarySkills={librarySkills}
    onInstallSkill={installLibrarySkill}
    onLoadSkillHistory={loadSkillHistory}
    onQueryChange={setQuery}
    onRefreshDefinition={() => loadDefinition()}
    onRefreshLocal={refreshLocalWorkspace}
    onRefreshInventory={async () => {
      const botUID = selectedBotUID;
      const previous = selectedDeviceIDRef.current;
      const devices = await loadDevices();
      const next = resolveAutomaticSkillHubDeviceID(devices);
      if (next && next === previous && botUID === selectedBotUIDRef.current) await loadLocalWorkspace(botUID, next);
    }}
    onRemoveSkill={removeSkill}
    onSearch={searchCatalogue}
    onSelectAgent={(nextBotUID) => {
      devicesRequestRef.current += 1;
      // Friend Bots only expose their synced abilities.
      if (isFriendBotUID(bots, nextBotUID)) setActiveSection('added');
      selectedBotUIDRef.current = nextBotUID;
      // Clear the previous Bot's route before selecting a new one. Device
      // discovery will either bind an exact server Runtime (and cancel this
      // intent) or select a desktop Runtime that is allowed to switch Bots.
      devicesRef.current = [];
      selectedDeviceIDRef.current = '';
      setDevices([]);
      setSelectedDeviceID('');
      setRuntimeRouteError('');
      requestedBotSwitchRef.current = nextBotUID;
      if (!embedded) setAddedSkillQuery('');
      rememberSkillHubBotUID(user?.uid, nextBotUID);
      localRequestRef.current += 1;
      setSelectedBotUID(nextBotUID);
    }}
    onShareLocalSkill={shareLocalSkill}
    onSyncWorkspace={syncWorkspaceToAgent}
    onUpdateSkill={updateSkill}
    query={query}
    saving={saving || installs.busy}
    selectedAgentName={selectedAgent ? botLabel(selectedAgent) : ''}
    selectedAgentRelation={selectedAgent?.relation || 'owner'}
    skillHubUpdateDetailsByID={skillHubUpdateSummary?.detailsBySkillID}
    selectedBotUID={selectedBotUID}
    selectedDeviceID={selectedDeviceID}
    sharingSkill={sharingSkill}
    supportsWorkspaceSync={devices.find(device => String(device?.deviceId || '') === String(selectedDeviceID || ''))?.capabilities?.includes(SKILLHUB_DEVICE_TOOLS.syncWorkspace) === true}
    syncingWorkspace={syncingWorkspace}
    skillAction={skillAction}
  /></MarketplaceProvider>;
}
