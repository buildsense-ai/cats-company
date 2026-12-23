import { api, getAuthRevision, getToken, isCurrentAuthSession } from '../api';
import { resolveSkillHubEntry, isPrivateSkillHubReference } from './skillhub-entry';
import { recordSkillAdditions } from './skillhub-addition-order';

export function canQueueSkill(skill) {
  return Boolean(skill?.skillId && !skill.isLocalSkill && !isPrivateSkillHubReference(skill.skillId)
    && (!skill.source || skill.source === 'skillhub'));
}

const complete = skill => skill.latestVersion && /^[0-9a-f]{64}$/.test(skill.contentHash || '');

async function resolveReference(skill) {
  const item = complete(skill) ? skill : resolveSkillHubEntry(skill, await api.getSkillHubSkill(skill.skillId));
  if (!canQueueSkill(item) || item.skillId !== skill.skillId || !complete(item)) {
    throw new Error('暂时无法取得推荐稳定版本，请稍后重试。');
  }
  return { source: 'skillhub', skillId: item.skillId, version: item.latestVersion, contentHash: item.contentHash };
}

// Owned by the signed-in workspace, so returning to chat does not interrupt a
// write. Each Agent has one writer and its own revision chain, never a shared
// "current Agent" pointer. No credentials or jobs are persisted to storage.
export function createSkillInstallQueue() {
  const listeners = new Set();
  let snapshot = { busy: false, items: [] };
  let waiting = [];
  function publish(change, event) {
    snapshot = { ...snapshot, ...change };
    listeners.forEach(listener => listener(event));
  }
  function mark(items, state, error = '') {
    const ids = new Set(items.map(item => item.skillId));
    publish({ items: snapshot.items.map(item => ids.has(item.skillId) ? { ...item, state, error } : item) });
  }
  async function drain(context) {
    const { botUID, ownerUID, apply, onSaved, onFinish } = context;
    const token = getToken();
    const revision = getAuthRevision();
    const current = () => isCurrentAuthSession(token, revision);
    let definition = context.definition;
    try {
      // Gather rapid clicks before the first request. Later clicks arriving
      // during a write or apply are drained together on the next pass.
      if (context.delay) await new Promise(resolve => setTimeout(resolve, context.delay));
      else await Promise.resolve();
      while (waiting.length && current()) {
        const batch = waiting;
        waiting = [];
        mark(batch, 'saving');
        const valid = [];
        for (const skill of batch) {
          if (!current()) return;
          try {
            valid.push({ skill, ref: await resolveReference(skill) });
          } catch (error) {
            mark([skill], 'failed', error.message || '无法读取能力版本');
          }
        }
        if (!current()) return;
        if (!valid.length) continue;
        if (!context.targetUnchanged()) {
          mark([...valid.map(entry => entry.skill), ...waiting], 'failed', '已切换助手，请重新添加');
          break;
        }
        const additions = valid.filter(({ skill, ref }) => {
          if (!definition.skills.some(item => item.skillId === ref.skillId)) return true;
          mark([skill], 'failed', '该能力已在配置中，请核对当前版本');
          return false;
        });
        const skills = additions.map(entry => entry.skill);
        if (!skills.length) continue;
        try {
          const next = await api.updateBotDefinitionSkills(botUID, definition.revision,
            [...definition.skills, ...additions.map(entry => entry.ref)]);
          if (!current()) return;
          if (!Array.isArray(next?.skills) || !Number.isSafeInteger(next.revision)
            || (next.botId != null && String(next.botId) !== botUID)) throw new Error('无法确认保存结果，请刷新重试');
          recordSkillAdditions(ownerUID, botUID, definition.skills, next.skills);
          definition = next;
          publish({}, { saved: next });
          void Promise.resolve().then(() => current() && onSaved?.()).catch(() => {});
        } catch (error) {
          if (!current()) return;
          const message = error.status === 409 ? '配置刚刚被其他操作更新，已刷新，请再试一次。'
            : error.message || '保存失败，请刷新重试';
          mark([...skills, ...waiting], 'failed', message);
          publish({}, { refresh: true });
          break;
        }
        const saved = [];
        for (const { skill, ref } of additions) {
          if (definition.skills.some(item => item.skillId === ref.skillId && item.version === ref.version
            && item.contentHash === ref.contentHash)) saved.push(skill);
          else mark([skill], 'failed', '配置中未找到该版本');
        }
        if (!saved.length || !current()) continue;
        mark(saved, 'applying');
        const result = await apply().catch(() => ({ status: 'pending' }));
        if (!current()) return;
        mark(saved, result.status === 'applied' ? 'done' : 'pending');
        if (result.status === 'applied') {
          mark(snapshot.items.filter(item => item.state === 'pending'), 'done');
          publish({}, { applied: true });
        }
      }
    } finally {
      waiting = [];
      if (!current()) publish({ busy: false, items: [] });
      else {
        publish({ busy: false });
        if (!listeners.size) onFinish?.(snapshot.items);
      }
    }
  }
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => snapshot,
    confirmApplied(skillIDs) {
      const ids = new Set(skillIDs);
      const confirmed = snapshot.items.filter(item => item.state === 'pending' && ids.has(item.skillId));
      if (confirmed.length) mark(confirmed, 'done');
    },
    reconcile(skills) {
      if (snapshot.busy || !snapshot.items.length) return;
      const items = snapshot.items.flatMap(item => {
        const match = skills.find(skill => skill.skillId === item.skillId);
        if (item.state === 'failed') return match ? [] : [item];
        if (!match) return [];
        return [item];
      });
      if (items.length !== snapshot.items.length || items.some((item, i) => item !== snapshot.items[i])) publish({ items });
    },
    dismiss() {
      if (!snapshot.busy) publish({ items: [] });
    },
    enqueue(skills, context) {
      const existing = snapshot.busy ? snapshot.items : snapshot.items.filter(item => item.state !== 'done');
      const fresh = new Map();
      for (const skill of skills) {
        if (!canQueueSkill(skill) || existing.some(item => item.skillId === skill.skillId && item.state !== 'failed')
          || context.definition.skills.some(item => item.skillId === skill.skillId)) continue;
        fresh.set(skill.skillId, skill);
      }
      if (!fresh.size) return;
      const start = !snapshot.busy;
      waiting.push(...fresh.values());
      publish({ busy: true, items: [
        ...existing.filter(item => !fresh.has(item.skillId)),
        ...Array.from(fresh.values(), skill => ({ ...skill, state: 'queued' })),
      ] });
      if (start) void drain(context);
    },
  };
}
