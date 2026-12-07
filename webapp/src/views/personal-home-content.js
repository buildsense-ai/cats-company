import { useEffect, useState } from 'react';
import { api, resolveMediaURL } from '../api';
import { getAuthRevision } from '../auth-session';

const contentFreshnessMs = 30_000;
const contentRefreshEvents = ['cc:data-changed', 'cc:cloud-artifacts-changed', 'cc:workbench-content-changed'];
let contentSnapshot = null;
if (typeof window !== 'undefined') {
  window.addEventListener('cc:auth-changed', () => { contentSnapshot = null; });
  for (const event of contentRefreshEvents) {
    window.addEventListener(event, () => { if (contentSnapshot) contentSnapshot.loadedAt = 0; });
  }
}

function currentSnapshot(userId) {
  return contentSnapshot?.userId === userId && contentSnapshot.auth === getAuthRevision()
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

async function loadFiles(options, onFiles) {
  const result = await api.getConversations(options);
  const topics = new Map();
  for (const row of result.conversations || []) {
    const id = row.topic_id || row.topic || row.id;
    if (id) topics.set(id, {
      topicId: id, name: row.name || row.title || id, isGroup: row.is_group,
      groupId: row.group_id, friendId: row.friend_id, avatar_url: row.avatar_url, isBot: row.is_bot, hasBot: row.has_bot,
    });
  }

  const pending = [...topics.values()].map(topic => ({ topic, cursor: {}, seen: new Set() }));
  let next = 0;
  let incomplete = false;
  async function readTopics() {
    while (next < pending.length && !options.signal.aborted) {
      const { topic, cursor, seen } = pending[next++];
      const { topicId, name: source } = topic;
      try {
        const page = await api.getTopicFiles(topicId, { ...options, ...cursor, limit: cursor.beforeId ? 100 : 24 });
        onFiles((page.files || []).map(file => ({
          id: `file:${topicId}:${file.id}`,
          title: file.name || '未命名文件',
          section: file.type === 'image' || file.mime_type?.startsWith('image/') ? 'image' : 'file',
          topic, source, messageId: Number(file.message_id) || 0, updatedAt: file.created_at,
          attachmentIndex: file.block_index,
          url: homeURL(file.url), thumbnail: homeURL(file.thumbnail),
          mimeType: file.mime_type, size: file.size, fileKey: file.file_key,
        })));
        if (page.has_more) {
          const key = `${page.next_before_id}:${page.next_before_created_at || ''}`;
          if (!page.next_before_id || seen.has(key)) {
            incomplete = true;
            continue;
          }
          seen.add(key);
          pending.push({ topic, cursor: { beforeId: page.next_before_id, beforeCreatedAt: page.next_before_created_at }, seen });
        }
      } catch {
        if (!options.signal.aborted) incomplete = true;
      }
    }
  }
  // Read the first page of each chat before continuing into older pages.
  await Promise.all(Array.from({ length: Math.min(topics.size, 4) }, readTopics));
  return incomplete;
}

function isUserUploadedApp(artifact, userId) {
  if (!artifact.id || !['html', 'mini_app'].includes(artifact.kind) || (artifact.status && artifact.status !== 'active')) return false;
  if (artifact.uploader_uid) return String(artifact.uploader_uid) === userId;
  return artifact.uploaded_by_me === true || (artifact.creator_type === 'user' && String(artifact.creator_uid) === userId);
}

async function loadApps(userId, rosterRequest, options, onItems) {
  const uid = String(userId);
  const { signal } = options;
  let incomplete = false;
  const registeredByPublisher = new Map();
  const uploadsByAgent = new Map();
  const items = () => {
    const fromCatalogue = mergeById([...registeredByPublisher.values()].flat());
    const knownURLs = new Set(fromCatalogue.map(app => app.url).filter(Boolean));
    const knownIds = new Set(fromCatalogue.map(app => app.id));
    const uploaded = [];
    for (const [agentUid, uploads] of uploadsByAgent) {
      for (const artifact of uploads) {
        const url = homeURL(artifact.url);
        if (!url || knownURLs.has(url)) continue;
        knownURLs.add(url);
        const legacyId = `upload:${artifact.id}`;
        const id = knownIds.has(legacyId) ? `upload:${agentUid}:${artifact.id}` : legacyId;
        knownIds.add(id);
        uploaded.push({
          id, title: artifact.title || '未命名应用', section: 'app', source: '上传的应用', url,
          updatedAt: artifact.updated_at || artifact.created_at,
        });
      }
    }
    return [...fromCatalogue, ...uploaded];
  };

  const listRegistered = async (agentUid) => {
    try {
      const result = await api.listArtifactApps(agentUid, options);
      if (signal.aborted) return;
      const registered = (result.apps || []).filter(app => {
        if (!app.id) return false;
        const creator = String(app.creator_uid ?? '').trim();
        if (creator && creator !== '0') return creator === uid;
        return String(app.agent) === uid || app.can_manage === true;
      })
        .map(app => ({ id: `app:${app.id}`, appId: app.id, title: app.title || '未命名应用',
          section: 'app', source: '我的应用', url: homeURL(app.url), updatedAt: app.updated_at || app.created_at }));
      registeredByPublisher.set(agentUid ?? uid, registered);
      if (registered.length) onItems(items());
    } catch {
      incomplete = true;
    }
  };

  const listUploads = async (agentUid) => {
    try {
      const result = await api.getCloudArtifacts(agentUid, 'active', options);
      if (signal.aborted) return;
      const uploads = (result.artifacts || []).filter(artifact => isUserUploadedApp(artifact, uid));
      uploadsByAgent.set(agentUid, uploads);
      if (uploads.length) onItems(items());
    } catch {
      incomplete = true;
    }
  };

  const listAssistantApps = async () => {
    let agents;
    try {
      agents = await rosterRequest;
    } catch {
      if (signal.aborted) return;
      incomplete = true;
      const owned = await api.getMyBots(options).catch(() => null);
      agents = owned?.bots || [];
    }
    if (signal.aborted) return;
    const agentUids = [...new Set(agents.map(agent => String(agent.uid || agent.id || '').trim()))]
      .filter(agentUid => /^[1-9]\d*$/.test(agentUid) && agentUid !== uid);
    const requests = agentUids.flatMap(agentUid => [
      () => listRegistered(agentUid),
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

  // The account catalog only returns direct publications. Each assistant also
  // has a publication catalog and a separate catalog of older uploads.
  await Promise.all([listRegistered(), listAssistantApps()]);
  return { items: items(), incomplete };
}

export function usePersonalHomeContent(userId) {
  const [attempt, setAttempt] = useState(0);
  const [files, setFiles] = useState(() => currentSnapshot(userId)?.files || { items: [], loading: true });
  const [apps, setApps] = useState(() => currentSnapshot(userId)?.apps || { items: [], loading: true });
  const [roster, setRoster] = useState(() => currentSnapshot(userId)?.roster || { agents: null, agentError: false });
  useEffect(() => {
    let timer;
    const refresh = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setAttempt(value => value + 1), 150);
    };
    for (const event of contentRefreshEvents) window.addEventListener(event, refresh);
    return () => {
      window.clearTimeout(timer);
      for (const event of contentRefreshEvents) window.removeEventListener(event, refresh);
    };
  }, []);
  useEffect(() => {
    const snapshot = currentSnapshot(userId);
    if (attempt === 0 && snapshot && Date.now() - snapshot.loadedAt < contentFreshnessMs) return;
    const controller = new AbortController();
    const { signal } = controller;
    const auth = getAuthRevision();
    const isCurrent = () => !signal.aborted && auth === getAuthRevision();
    const options = { signal, timeoutMs: 12000 };
    setFiles({ items: snapshot?.files.items || [], loading: true });
    setApps({ items: snapshot?.apps.items || [], loading: true });
    setRoster(current => ({ ...current, agentError: false }));
    const rosterRequest = api.getAgents(options).then(({ agents }) => {
      if (!Array.isArray(agents)) throw new Error('Invalid assistant list');
      return agents.filter(agent => agent?.uid || agent?.id);
    });
    const rosterResult = rosterRequest.then(agents => ({ agents, agentError: false }),
      () => ({ agents: snapshot?.roster.agents || null, agentError: true }));
    rosterResult.then(result => { if (isCurrent()) setRoster(result); });

    // Merge each page once and publish a single update per frame. Large
    // histories may finish several requests before the next paint.
    const filesById = new Map();
    let frame = 0;
    const updateFiles = (loading, incomplete) => {
      if (frame) window.cancelAnimationFrame(frame);
      frame = 0;
      const result = { items: [...filesById.values()], loading, incomplete };
      if (isCurrent()) setFiles(result);
      return result;
    };
    const filesResult = loadFiles(options, items => {
      if (!isCurrent() || !items.length) return;
      for (const item of items) filesById.set(item.id, item);
      if (!frame) frame = window.requestAnimationFrame(() => updateFiles(true));
    }).then(incomplete => updateFiles(false, incomplete), () => updateFiles(false, true));
    const appsResult = loadApps(userId, rosterRequest, options, items => {
      if (isCurrent()) setApps({ items, loading: true });
    }).catch(() => ({ items: [], incomplete: true })).then(result => {
      const next = { ...result, loading: false };
      if (isCurrent()) setApps(next);
      return next;
    });
    void Promise.all([filesResult, appsResult, rosterResult]).then(([files, apps, roster]) => {
      if (isCurrent() && !files.incomplete && !apps.incomplete && !roster.agentError) {
        contentSnapshot = { userId, auth, files, apps, roster, loadedAt: Date.now() };
      }
    });
    return () => {
      controller.abort();
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [attempt, userId]);
  return { files, apps, ...roster, refresh: () => setAttempt(value => value + 1) };
}
