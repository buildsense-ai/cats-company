import { useEffect, useState } from 'react';
import { api, getAuthRevision } from '../api';

function readCache(uid) {
  try { return JSON.parse(localStorage.getItem('qingjian.device.' + uid)) || {}; }
  catch { return {}; }
}

function cache(uid, aliases) {
  try { localStorage.setItem('qingjian.device.' + uid, JSON.stringify(aliases)); }
  catch { return false; }
  return true;
}

export async function saveDeviceAlias(uid, id, label) {
  const revision = getAuthRevision();
  const current = () => {
    if (revision !== getAuthRevision()) throw new Error('账号已切换');
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    current();
    const {app, deviceAliasSync} = await api.openPersonalWorkbench(undefined, {timeoutMs: 8000});
    current();
    const aliases = {...(deviceAliasSync ? app.definition.deviceAliases : readCache(uid))};
    if (label) aliases[id] = label;
    else delete aliases[id];
    if (!deviceAliasSync) {
      if (!cache(uid, aliases)) throw new Error('无法保存本地别名');
      return {aliases, synced:false};
    }
    try {
      const result = await api.savePersonalWorkbench(app.id, {
        revision:app.revision, definition:{...app.definition,deviceAliases:aliases},
      });
      current();
      const names = result.app.definition.deviceAliases || {};
      if ((names[id] || '') !== label) throw new Error('别名未能同步');
      cache(uid,names);
      return {aliases:names,synced:true};
    } catch (error) {
      if (attempt || error.status !== 409) throw error;
    }
  }
}

export function useDeviceAliases(uid, enabled) {
  const [names, setNames] = useState(() => readCache(uid));
  const [status, setStatus] = useState('读取中');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!enabled || !uid) return;
    const abort = new AbortController();
    const revision = getAuthRevision();
    api.openPersonalWorkbench(undefined, {signal:abort.signal, timeoutMs:8000}).then(result => {
      if (abort.signal.aborted || revision !== getAuthRevision()) return;
      if (!result?.deviceAliasSync) { setStatus('服务器未升级 · 仅本机'); return; }
      const aliases = result.app.definition.deviceAliases || {};
      setNames(aliases);
      cache(uid,aliases);
      setStatus('账号同步');
    }).catch(() => { if (!abort.signal.aborted) setStatus('同步暂不可用'); });
    return () => abort.abort();
  }, [uid,enabled]);
  async function save(id,label) {
    if (saving || !uid) return false;
    setSaving(true);
    try {
      const result = await saveDeviceAlias(uid,id,label.trim());
      setNames(result.aliases);
      setStatus(result.synced ? '已同步到账号' : '服务器未升级 · 仅本机');
      return true;
    } catch {
      setStatus('保存失败，请重试');
      return false;
    } finally { setSaving(false); }
  }
  return {names,status,saving,save};
}
