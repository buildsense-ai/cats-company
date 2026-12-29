import { useEffect, useState } from 'react';
import { api, resolveMediaURL } from '../api';
import { getAuthRevision } from '../auth-session';
import { canSubmitCreation } from '../widgets/creation-entry';
import { parseArtifactV2URL } from '../utils/artifact-v2';
import { ownedTaskAgent } from '../utils/tide-model-policy';

const contentFreshnessMs = 30_000;
let contentSnapshot = null;
let fileSnapshot = null;
let fileGeneration = 0;
export function invalidateWorkbenchFiles() {
  fileGeneration++;
  fileSnapshot = null;
  if (contentSnapshot) contentSnapshot.filesAt = contentSnapshot.appsAt = 0;
}
if (typeof window !== 'undefined') {
  window.addEventListener('cc:auth-changed', () => { invalidateWorkbenchFiles(); contentSnapshot = null; });
  for (const event of ['cc:data-changed', 'cc:cloud-artifacts-changed']) {
    window.addEventListener(event, invalidateWorkbenchFiles);
  }
}

function currentSnapshot(userId, tide) {
  return contentSnapshot?.userId === userId && contentSnapshot.tide === tide && contentSnapshot.auth === getAuthRevision()
    ? contentSnapshot : null;
}

export function homeURL(value) {
  if (!value) return '';
  try {
    const url = new URL(resolveMediaURL(value), window.location.origin);
    return /^https?:$/.test(url.protocol) ? url.href : '';
  } catch {
    return '';
  }
}

function mergeById(items) {
  return [...new Map(items.map(item => [item.id, item])).values()];
}

function appThumbnail(app) {
  for (const src of [app.cover_url, app.cover, app.thumbnail_url, app.thumbnail, app.image_url, app.icon_url, app.avatar_url]) {
    if (typeof src !== 'string' || !src.trim()) continue;
    if (/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/i.test(src)) return src;
    if (/^(https?:\/\/|\/(?!\/))/i.test(src)) {
      const url = homeURL(src);
      if (url) return url;
    }
  }
  return '';
}

const topicBatch = 12;
const accessLost = error => [401, 403, 404].includes(Number(error?.status));

function workbenchItem(file, topic, sourcePage) {
  const { topicId, name: source } = topic;
  const id = `file:${topicId}:${file.id}`;
  return {
    id, title: file.name || '未命名文件',
    section: file.type === 'image' || file.mime_type?.startsWith('image/') ? 'image' : 'file',
    topic, source, messageId: Number(file.message_id) || 0, updatedAt: file.created_at,
    sourcePage, attachmentIndex: file.block_index,
    url: homeURL(file.url), thumbnail: homeURL(file.thumbnail),
    mimeType: file.mime_type, size: file.size, fileKey: file.file_key,
  };
}

// A page contains at most 100 messages across all readable topics. The same
// composite cursor also bounds a single-topic recheck before attaching.
async function readFilePage(options, topics, previous) {
  const cursor = previous?.pending[0] || {};
  const page = await api.getWorkbenchFiles({ ...options, ...cursor });
  if (!Array.isArray(page?.files)) throw new Error('Invalid workbench files');
  const files = new Map(previous?.items.map(item => [item.id, item]));
  const pages = new Map();
  for (const file of page.files) {
    const topic = topics.get(file.topic_id);
    if (!topic) continue;
    if (!pages.has(topic)) pages.set(topic, { topic, cursor });
    const item = workbenchItem(file, topic, pages.get(topic));
    files.set(item.id, item);
  }
  const pending = [];
  if (page.has_more) {
    const { next_before_id: beforeId, next_before_created_at: beforeCreatedAt } = page;
    if (!(beforeId > 0) || !Number.isFinite(Date.parse(beforeCreatedAt))
        || previous?.cursors?.has(beforeCreatedAt + '/' + beforeId)) {
      throw new Error('Invalid workbench cursor');
    }
    pending.push({ beforeId, beforeCreatedAt });
  }
  const cursors = new Set(previous?.cursors);
  if (pending.length) cursors.add(pending[0].beforeCreatedAt + '/' + pending[0].beforeId);
  return { topics, items: [...files.values()], pending, cursors, incomplete: false };
}

export async function loadWorkbenchFiles({ userId, ...options }, args = {}) {
  if (args.verify) return loadPages(options, args);
  const auth = getAuthRevision();
  const version = fileGeneration;
  const cached = fileSnapshot;
  if (userId && !args.action && cached?.userId === userId && auth === cached.auth
      && Date.now() - cached.time < contentFreshnessMs) return cached.files;
  let files;
  try {
    files = await loadPages(options, args);
  } catch (error) {
    if (cached === fileSnapshot && version === fileGeneration && auth === getAuthRevision()) {
      fileSnapshot = null;
      if (accessLost(error) && contentSnapshot) contentSnapshot.files = null;
    }
    throw error;
  }
  if (userId && !options.signal.aborted && auth === getAuthRevision() && version === fileGeneration) {
    fileSnapshot = files.incomplete ? null : { userId, auth, time: Date.now(), files };
  }
  return files;
}

async function loadPages(options, { previous, action, onFiles, verify } = {}) {
  if (previous?.topics && (action === 'more' || (action === 'retry' && previous.pending.length))) {
    return readFilePage(options, previous.topics, previous);
  }
  const extending = action === 'more';
  const retrying = action === 'retry' && previous?.failed?.length;
  const files = new Map((previous?.items || []).map(item => [item.id, item]));
  let pending = [...(previous?.pending || [])];
  let failed = extending ? [...(previous?.failed || [])] : [];
  let visited = new Set(previous?.visited || []);
  let jobs;
  if (verify) {
    // Re-read only the selected pages using the same conversation access checks.
    jobs = [...new Set(verify.map(item => item.sourcePage))].map(page => ({ ...page, seen: new Set() }));
  } else if (retrying) {
    jobs = [...previous.failed];
  } else if (extending) {
    jobs = pending.splice(0, topicBatch);
  } else {
    const result = await api.getConversations(options);
    const topics = new Map();
    for (const row of result.conversations || []) {
      const id = row.topic_id || row.topic || row.id;
      if (id) topics.set(id, {
        topicId: id, name: row.name || row.title || id, isGroup: row.is_group,
        projectId: row.project_id, projectName: row.project_name,
        groupId: row.group_id, friendId: row.friend_id, avatar_url: row.avatar_url, isBot: row.is_bot, hasBot: row.has_bot,
      });
    }
    if (topics.size && api.getWorkbenchFiles) {
      try {
        return await readFilePage(options, topics);
      } catch (error) {
        // Older servers do not have the aggregated endpoint. Never bypass
        // an authorization failure or fan out on a transient outage.
        if (options.signal.aborted || ![404, 405, 501].includes(error?.status)) throw error;
      }
    }
    for (const [key, file] of files) if (!topics.has(file.topic.topicId)) files.delete(key);
    // Refresh previously visible topics together. Defer older conversations
    // and subsequent pages until scrolling or a full search requests them.
    pending = [];
    jobs = [];
    for (const topic of topics.values()) {
      const job = { topic, cursor: {}, seen: new Set() };
      if (jobs.length < topicBatch || visited.has(topic.topicId)) jobs.push(job);
      else pending.push(job);
    }
    visited = new Set();
  }

  let next = 0;
  const replacements = new Map();
  const publish = () => ({ items: [...files.values()], pending, failed, visited, incomplete: failed.length > 0 });
  async function readTopics() {
    while (next < jobs.length && !options.signal.aborted) {
      const job = jobs[next++];
      const { topic, cursor, seen } = job;
      const { topicId } = topic;
      visited.add(topicId);
      try {
        const page = await api.getTopicFiles(topicId, { ...options, ...cursor, limit: cursor.beforeId || verify ? 100 : 24 });
        if (options.signal.aborted) return;
        const sourcePage = { topic, cursor };
        if (!cursor.beforeId) replacements.set(topicId, new Set());
        for (const file of page.files || []) {
          const id = `file:${topicId}:${file.id}`;
          replacements.get(topicId)?.add(id);
          files.set(id, workbenchItem(file, topic, sourcePage));
        }
        if (page.has_more && !verify) {
          const key = `${page.next_before_id}:${page.next_before_created_at || ''}`;
          if (!page.next_before_id || seen.has(key)) {
            failed.push({ topic, cursor: {}, seen: new Set() });
            continue;
          }
          const older = { topic, cursor: { beforeId: page.next_before_id, beforeCreatedAt: page.next_before_created_at },
            seen: new Set([...seen, key]) };
          if (previous?.visited?.has(topicId) && !extending) jobs.push(older);
          else pending.push(older);
        } else if (!verify && replacements.has(topicId)) {
          const current = replacements.get(topicId);
          for (const [key, file] of files) {
            if (file.topic.topicId === topicId && !current.has(key)) files.delete(key);
          }
        }
        if (onFiles && !previous?.items?.length && files.size) onFiles(publish());
      } catch (error) {
        if (options.signal.aborted) return;
        if (accessLost(error)) {
          for (const [key, file] of files) if (file.topic.topicId === topicId) files.delete(key);
        }
        failed.push({ topic, cursor: {}, seen: new Set() });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(jobs.length, 4) }, readTopics));
  return publish();
}

function isUserUploadedApp(artifact, userId) {
  if (!artifact.id || !['html', 'mini_app'].includes(artifact.kind) || (artifact.status && artifact.status !== 'active')) return false;
  if (artifact.uploader_uid) return String(artifact.uploader_uid) === userId;
  return artifact.uploaded_by_me === true || (artifact.creator_type === 'user' && String(artifact.creator_uid) === userId);
}

async function loadApps(userId, rosterRequest, options, onItems, previous, retry, tide) {
  const uid = String(userId);
  const { signal } = options;
  let incomplete = false;
  const failed = new Set();
  const registeredByPublisher = new Map();
  const uploadsByAgent = new Map();
  const reuse = (key, agentUid, map, prior, failure) => {
    if (!failure && (!retry || !prior || previous.failed?.has(key))) return false;
    if (failure) { failed.add(key); incomplete = true; }
    if (prior?.has(agentUid) && !accessLost(failure)) map.set(agentUid, prior.get(agentUid));
    return true;
  };
  const catalogue = () => [...registeredByPublisher.entries()]
    .sort(([a], [b]) => a.localeCompare(b)).flatMap(([, rows]) => rows);
  const items = () => {
    const fromCatalogue = mergeById(catalogue().filter(app => !app.shared));
    const knownURLs = new Set(fromCatalogue.map(app => app.url).filter(Boolean));
    const knownIds = new Set(fromCatalogue.map(app => app.id));
    const uploaded = [];
    for (const [agentUid, uploads] of [...uploadsByAgent].sort(([a], [b]) => a.localeCompare(b))) {
      for (const artifact of uploads) {
        const url = homeURL(artifact.url);
        if (!url || knownURLs.has(url)) continue;
        knownURLs.add(url);
        const legacyId = `upload:${artifact.id}`;
        const id = knownIds.has(legacyId) ? `upload:${agentUid}:${artifact.id}` : legacyId;
        knownIds.add(id);
        uploaded.push({
          id, favoriteId: `upload:${agentUid}:${artifact.id}`, title: artifact.title || '未命名应用', section: 'app', source: '上传的应用', url,
          thumbnail: appThumbnail(artifact), updatedAt: artifact.updated_at || artifact.created_at,
        });
      }
    }
    return [...fromCatalogue, ...uploaded];
  };

  const listRegistered = async (agentUid) => {
    const key = 'apps:' + (agentUid ?? uid);
    if (reuse(key, agentUid ?? uid, registeredByPublisher, previous?.registeredByPublisher)) return;
    try {
      const result = await api.listArtifactApps(agentUid, agentUid ? { ...options, agentCatalog: true } : options);
      if (signal.aborted) return;
      const registered = (result.apps || []).filter(app => app?.id).map(app => {
        const creator = String(app.creator_uid ?? '').trim();
        const mine = creator && creator !== '0' ? creator === uid : String(app.agent) === uid || app.can_manage === true;
        return { id: `app:${app.id}`, appId: app.id, title: app.title || '未命名应用',
          section: 'app', shared: !mine, source: mine ? '我的应用' : '共享应用',
          thumbnail: appThumbnail(app), url: homeURL(app.url || app.urls?.[0]), updatedAt: app.updated_at || app.created_at };
      });
      registeredByPublisher.set(agentUid ?? uid, registered);
      if (registered.some(app => !app.shared)) onItems(items());
    } catch (error) {
      reuse(key, agentUid ?? uid, registeredByPublisher, previous?.registeredByPublisher, error);
    }
  };

  const listUploads = async (agentUid) => {
    const key = 'uploads:' + agentUid;
    if (reuse(key, agentUid, uploadsByAgent, previous?.uploadsByAgent)) return;
    try {
      const result = await api.getCloudArtifacts(agentUid, 'active', options);
      if (signal.aborted) return;
      const uploads = (result.artifacts || []).filter(artifact => artifact && isUserUploadedApp(artifact, uid));
      uploadsByAgent.set(agentUid, uploads);
      if (uploads.length) onItems(items());
    } catch (error) {
      reuse(key, agentUid, uploadsByAgent, previous?.uploadsByAgent, error);
    }
  };

  const listPublicReleases = async () => {
    if (!canSubmitCreation(userId) || !api.listArtifactV2Apps) return;
    const key = 'releases';
    if (reuse(key, key, registeredByPublisher, previous?.registeredByPublisher)) return;
    try {
      const result = await api.listArtifactV2Apps({ ...options, minePublic: true });
      if (signal.aborted) return;
      const releases = (result.apps || []).flatMap(app => {
        if (!app?.id || String(app.owner_id) !== uid || app.visibility !== 'public' || !app.live_release_id) return [];
        const link = parseArtifactV2URL(app.url, result.app_domain);
        return link && link.slug === app.slug ? [{
          id: 'release:' + app.id, title: app.title || app.slug, section: 'app', source: '公开造物',
          thumbnail: appThumbnail(app), url: link.url, updatedAt: app.updated_at || app.created_at,
        }] : [];
      });
      registeredByPublisher.set(key, releases);
      if (releases.length) onItems(items());
    } catch (error) {
      if (error?.status !== 404) reuse(key, key, registeredByPublisher, previous?.registeredByPublisher, error);
    }
  };

  const listAssistantApps = async () => {
    let agents;
    try {
      agents = await rosterRequest;
    } catch {
      if (signal.aborted) return;
      incomplete = true;
      failed.add('roster');
      if (tide) return;
      const owned = await api.getMyBots(options).catch(() => null);
      agents = owned?.bots || [];
    }
    if (signal.aborted) return;
    const agentUids = [...new Set(agents.map(agent => String(agent.uid || agent.id || '').trim()))]
      .filter(agentUid => /^[1-9]\d*$/.test(agentUid) && agentUid !== uid);
    const owned = new Set(agents.filter(agent => agent.relation === 'owner' || agent.is_owner === true)
      .map(agent => String(agent.uid || agent.id)));
    const requests = agentUids.flatMap(agentUid => [
      ...(!tide && !owned.has(agentUid) ? [() => listRegistered(agentUid)] : []),
      () => listUploads(agentUid),
    ]);
    let next = 0;
    async function readCatalogs() {
      while (next < requests.length && !signal.aborted) {
        await requests[next++]();
      }
    }
    await Promise.all(Array.from({ length: Math.min(requests.length, 4) }, readCatalogs));
  };

  // One account request covers direct and owned-assistant publications.
  // The general workbench also includes creations on shared publishers.
  await Promise.all([listRegistered(), listAssistantApps(), listPublicReleases()]);
  // Keep shared catalogue entries out of personal results and exports. Only
  // explicitly starred, still accessible apps can appear in the favorites tab.
  const personal = items();
  const personalIds = new Set(personal.map(item => item.id));
  const shared = mergeById(catalogue().filter(app => app.shared && !personalIds.has(app.id)));
  return { items: personal, shared, incomplete, registeredByPublisher, uploadsByAgent, failed };
}

// A deadline covers a whole source, including the body and queued robot
// requests. A single slow node must not keep the entire vault busy.
function readSource(tide, run, done, fail) {
  const controller = new AbortController();
  const { signal } = controller;
  const auth = getAuthRevision();
  const current = () => !signal.aborted && auth === getAuthRevision();
  const timer = tide && setTimeout(() => {
    if (!current()) return;
    controller.abort();
    fail(new Error('vault source timeout'));
  }, 12000);
  run({ signal, timeoutMs: 12000 }, current).then(
    result => { if (current()) done(result); },
    error => { if (current()) fail(error); },
  ).finally(() => clearTimeout(timer));
  return () => { clearTimeout(timer); controller.abort(); };
}

export function usePersonalHomeContent(userId, tide = false) {
  const [fileAction, setFileAction] = useState(null);
  const [appAction, setAppAction] = useState(null);
  const cached = currentSnapshot(userId, tide);
  const [files, setFiles] = useState(() => cached?.files || { items: [], loading: true });
  const [apps, setApps] = useState(() => cached?.apps || { items: [], loading: true });
  const [roster, setRoster] = useState(() => cached?.roster || { agents: null, agentError: false });
  function refresh() {
    setFileAction({ type: 'refresh' });
    setAppAction({ type: 'refresh' });
  }
  useEffect(() => {
    let timer;
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(refresh, 150);
    };
    window.addEventListener('cc:data-changed', schedule);
    window.addEventListener('cc:cloud-artifacts-changed', schedule);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('cc:data-changed', schedule);
      window.removeEventListener('cc:cloud-artifacts-changed', schedule);
    };
  }, []);

  useEffect(() => {
    const snapshot = currentSnapshot(userId, tide);
    const previous = snapshot?.files;
    if (!fileAction && previous && Date.now() - snapshot.filesAt < contentFreshnessMs) return;
    const version = fileGeneration;
    setFiles({ ...previous, items: previous?.items || [], loading: true });
    let frame = 0;
    let latest;
    function commit(result) {
      if (frame) window.cancelAnimationFrame(frame);
      const files = { ...result, loading: false };
      contentSnapshot = { ...currentSnapshot(userId, tide), userId, tide, auth: getAuthRevision(), files,
        filesAt: files.incomplete || version !== fileGeneration ? 0 : Date.now() };
      setFiles(files);
    }
    const cancel = readSource(tide, (options, current) =>
      loadWorkbenchFiles({ ...options, userId }, { previous, action: fileAction?.type, onFiles: partial => {
        if (!current()) return;
        latest = partial;
        if (!frame) frame = window.requestAnimationFrame(() => {
          frame = 0;
          if (current()) setFiles({ ...latest, loading: true });
        });
      } }), commit, error => commit({
        ...(accessLost(error) ? { items: [] } : latest || previous || { items: [] }),
        incomplete: true,
      }));
    return () => {
      cancel();
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [fileAction, userId, tide]);

  useEffect(() => {
    const snapshot = currentSnapshot(userId, tide);
    if (!appAction && snapshot?.apps && Date.now() - snapshot.appsAt < contentFreshnessMs) return;
    const version = fileGeneration;
    const previous = snapshot?.apps;
    const retry = appAction?.type === 'retry' && Boolean(previous);
    let currentRoster = snapshot?.roster || { agents: null, agentError: true };
    let items = previous?.items || [];
    setApps({ ...previous, items, loading: true });
    function commit(result) {
      const apps = { ...result, loading: false };
      contentSnapshot = { ...currentSnapshot(userId, tide), userId, tide, auth: getAuthRevision(), apps,
        roster: currentRoster, appsAt: apps.incomplete || currentRoster.agentError || version !== fileGeneration ? 0 : Date.now() };
      setApps(apps);
      setRoster(currentRoster);
    }
    return readSource(tide, async (options, current) => {
      const reuseRoster = retry && !currentRoster.agentError;
      const rosterRequest = reuseRoster ? Promise.resolve(currentRoster.agents || []) :
        api.getAgents(tide ? { ...options, relation: 'owner' } : options).then(({ agents }) => {
          if (!Array.isArray(agents)) throw new Error('Invalid assistant list');
          // Older servers may ignore the owner filter.
          return agents.filter(agent => (agent?.uid || agent?.id) && (!tide || (ownedTaskAgent(agent)
            && (!agent.relation || agent.relation === 'owner')
            && (agent.owner_id == null || String(agent.owner_id) === String(userId)))));
        });
      if (!reuseRoster) {
        currentRoster = { agents: null, agentError: true };
        rosterRequest.then(agents => {
          if (current()) {
            currentRoster = { agents, agentError: false };
            setRoster(currentRoster);
          }
        }, error => {
          if (current() && !tide && !accessLost(error)) currentRoster.agents = snapshot?.roster?.agents || null;
        });
      }
      return loadApps(userId, rosterRequest, options, partial => {
        if (!current()) return;
        items = partial;
        if (!previous?.items.length) setApps({ items, loading: true });
      }, previous, retry, tide);
    }, commit, () => commit({ items, incomplete: true, failed: new Set(['timeout']) }));
  }, [appAction, userId, tide]);
  return { files, apps, ...roster, refresh,
    retry: () => {
      if (files.incomplete && !files.loading) setFileAction({ type: 'retry' });
      if ((apps.incomplete || roster.agentError) && !apps.loading) setAppAction({ type: 'retry' });
    },
    more: () => setFileAction({ type: 'more' }),
  };
}
