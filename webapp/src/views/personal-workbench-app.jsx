import React, { useEffect, useState } from 'react';
import { api, getAuthRevision, getToken, isCurrentAuthSession } from '../api';
import { useFeedback } from '../components/feedback-system';
import { readStorageValue, writeStorageValue } from '../utils/storage-access';
import PersonalHome from './personal-home';
import { workbenchDefinition } from './personal-workbench-definition';

const workbenchCustomizationEnabled = false;
// Reuse the last confirmed definition while reopening. Never submit the
// snapshot as a new default, or allow a write until its revision is verified.
let lastSettings;
if (typeof window !== 'undefined') {
  window.addEventListener('cc:auth-changed', () => { lastSettings = undefined; });
}

function rememberSettings(uid, value) {
  const app = normalizeApp(value);
  lastSettings = { uid, auth: getAuthRevision(), definition: app.definition };
  return app;
}

function normalizeApp(app) {
  if (!app?.id || !app.definition || !Number.isSafeInteger(app.revision) || app.revision < 1) {
    throw new Error('Invalid personal workbench response');
  }
  return { ...app, definition: workbenchDefinition(app.definition) };
}

const rejectsInitialDefinition = error => error.status === 400
  && ['personal_workbench_invalid_request', 'personal_workbench_invalid_definition'].includes(error.data?.error);

async function checkAccountAccess(uid, options) {
  try {
    const profile = await api.getMe(options);
    if (String(profile?.uid ?? profile?.id ?? '') === String(uid)) return { verified: true };
    return { error: '登录状态已变化，请重新登录。' };
  } catch (error) {
    if (error.status === 401) return { error: '登录已过期，请重新登录。' };
    if (error.status === 403) return { error: '当前账号无法访问工作台。' };
  }
  return {};
}

const localPreviewKey = uid => `cc_personal_home_v1:${uid}:local-preview`;

function readLocalPreview(uid) {
  try {
    const stored = normalizeApp(JSON.parse(readStorageValue(localPreviewKey(uid))));
    if (stored.id === `workbench-local-${uid}`) return { ...stored, localPreview: true };
  } catch { /* Local preview hasn't been saved or storage is unavailable. */ }
  return null;
}

function readInitialDefinition(user) {
  const title = Array.from((user.display_name || user.username || '个人工作台').trim()).slice(0, 60).join('') || '个人工作台';
  let previous;
  try {
    previous = JSON.parse(readStorageValue(`cc_personal_home_v1:${user.uid}`));
  } catch { /* The template still opens when a browser has no readable preferences. */ }
  const initial = workbenchDefinition(previous, title);
  initial.title = Array.from(initial.title.trim()).slice(0, 60).join('') || title;
  initial.bio = Array.from(initial.bio.trim()).slice(0, 240).join('');
  return initial;
}

export default function PersonalWorkbenchApp({ user, ...actions }) {
  const { notify } = useFeedback();
  const [app, setApp] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState('');
  const [opening, setOpening] = useState(true);
  const [initial] = useState(() => readInitialDefinition(user));
  const [loadingApp] = useState(() => ({
    id: `workbench-loading-${user.uid}`,
    definition: lastSettings && lastSettings.uid === user.uid && lastSettings.auth === getAuthRevision()
      ? lastSettings.definition : initial,
    readOnly: true,
  }));
  const retry = () => setAttempt(value => value + 1);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const token = getToken();
    const auth = getAuthRevision();
    const isCurrent = () => !signal.aborted && isCurrentAuthSession(token, auth);
    setError('');
    setOpening(true);
    const options = { signal, timeoutMs: 12000, authToken: token };
    api.openPersonalWorkbench(initial, options).catch(error => {
      if (isCurrent() && rejectsInitialDefinition(error)) return api.openPersonalWorkbench(undefined, options);
      throw error;
    }).then(result => {
      if (!isCurrent()) return;
      setApp(rememberSettings(user.uid, result?.app));
      if (attempt) notify('工作台设置已同步', { tone: 'success' });
    }).catch(async error => {
      if (!isCurrent()) return;
      if (import.meta.env.DEV || error.status === 401 || error.status === 403) {
        const access = await checkAccountAccess(user.uid, options);
        if (!isCurrent()) return;
        if (access.error) {
          setApp(null);
          setError(access.error);
          return;
        }
        if (import.meta.env.DEV && access.verified && loadingApp.definition === initial) {
          const localApp = readLocalPreview(user.uid) || {
            id: `workbench-local-${user.uid}`, definition: initial, revision: 1, localPreview: true,
          };
          setApp(localApp);
          if (attempt) notify('暂时无法同步工作台设置', { tone: 'error' });
          return;
        }
      }
      setApp(current => current || {
        id: `workbench-read-only-${user.uid}`, definition: loadingApp.definition, readOnly: true,
      });
      if (attempt) notify('暂时无法同步工作台设置', { tone: 'error' });
    }).finally(() => { if (isCurrent()) setOpening(false); });
    return () => controller.abort();
  }, [attempt, initial, loadingApp, notify, user.uid]);

  async function save(definition, revision) {
    const token = getToken();
    const auth = getAuthRevision();
    if (app.localPreview) {
      const current = readLocalPreview(user.uid) || app;
      if (!token || !isCurrentAuthSession(token, auth)) throw Error('登录状态已变化，请重新打开工作台。');
      if (current.revision !== revision) {
        setApp(current);
        throw Object.assign(new Error('工作台已有更新，请重新确认修改。'), { status: 409 });
      }
      const next = { ...current, definition: workbenchDefinition(definition), revision: revision + 1 };
      if (!writeStorageValue(localPreviewKey(user.uid), JSON.stringify(next))) {
        throw Error('浏览器暂时无法保存工作台。');
      }
      setApp(next);
      return;
    }
    try {
      const result = await api.savePersonalWorkbench(app.id, { definition, revision });
      if (!isCurrentAuthSession(token, auth)) throw Error('登录状态已变化，请重新打开工作台。');
      setApp(rememberSettings(user.uid, result.app));
    } catch (error) {
      if (error.status === 409 && error.data?.app?.id === app.id && isCurrentAuthSession(token, auth)) {
        setApp(rememberSettings(user.uid, error.data.app));
      }
      throw error;
    }
  }

  if (!error) return <PersonalHome key={user.uid} {...actions} user={user} app={app || loadingApp} onSave={save}
    canCustomize={workbenchCustomizationEnabled} onRetrySettings={retry} settingsLoading={opening} />;

  return <main className="cc-personal-home" aria-label="个人工作台">
    <div className="cc-personal-shell">
      <div className="cc-personal-empty">
        <p role="status">{error}</p>
        <button type="button" className="oc-btn oc-btn-default" onClick={retry}>重试</button>
      </div>
    </div>
  </main>;
}
