import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import './artifact-v2-grant-control.css';

function normalizeGrantMode(mode) {
  return mode === 'follow_active' ? 'follow_active' : 'pinned_session';
}

function resolveSessionLabel(grant, sessions) {
  const targetId = String(grant?.target_session_id || '').trim();
  const matched = Array.isArray(sessions)
    ? sessions.find((item) => item?.topic_id === targetId)
    : null;
  return String(matched?.name || grant?.harness_label || targetId || '已绑定').trim();
}

export default function ArtifactV2GrantControl({
  appId,
  topicId,
  isActive = true,
  reloadKey = 0,
}) {
  const [loaded, setLoaded] = useState(false);
  const [sessionInjection, setSessionInjection] = useState(null);
  const [grant, setGrant] = useState(null);
  const [sessions, setSessions] = useState([]);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [fallbackTopicId, setFallbackTopicId] = useState('');
  const anchorRef = useRef(null);
  const autoReboundKeyRef = useRef('');
  const loadedAppIdRef = useRef('');

  useEffect(() => {
    setOpen(false);
    setError('');
    autoReboundKeyRef.current = '';
  }, [appId, topicId]);

  useEffect(() => {
    if (!isActive) {
      setOpen(false);
      autoReboundKeyRef.current = '';
    }
  }, [isActive]);

  useEffect(() => {
    if (!open) return undefined;
    const handleMouseDown = (event) => {
      if (anchorRef.current && !anchorRef.current.contains(event.target)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  useEffect(() => {
    const id = String(appId || '').trim();
    if (!id || typeof api.getArtifactV2GrantContext !== 'function') {
      loadedAppIdRef.current = '';
      setLoaded(false);
      setSessionInjection(null);
      setGrant(null);
      setSessions([]);
      return undefined;
    }

    if (loadedAppIdRef.current !== id) {
      loadedAppIdRef.current = '';
      setLoaded(false);
      setSessionInjection(null);
      setGrant(null);
      setSessions([]);
      setError('');
    }

    if (!isActive) return undefined;

    const controller = new AbortController();
    let cancelled = false;
    setError('');

    Promise.resolve(api.getArtifactV2GrantContext(id, { signal: controller.signal }))
      .then((res) => {
        if (cancelled) return;
        const nextSessions = Array.isArray(res?.sessions) ? res.sessions : [];
        loadedAppIdRef.current = id;
        setSessionInjection(res?.session_injection || null);
        setGrant(res?.grant || null);
        setSessions(nextSessions);
        setFallbackTopicId((prev) => (
          nextSessions.some((item) => item?.topic_id === prev)
            ? prev
            : String(nextSessions[0]?.topic_id || '')
        ));
        setLoaded(true);
      })
      .catch(() => {
        if (cancelled) return;
        if (loadedAppIdRef.current !== id) {
          setSessionInjection(null);
          setGrant(null);
          setSessions([]);
          setLoaded(false);
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [appId, isActive, reloadKey]);

  const currentTopicId = String(topicId || '').trim();
  const isCurrentTopicEligible = Boolean(currentTopicId)
    && sessions.some((item) => item?.topic_id === currentTopicId);

  useEffect(() => {
    const id = String(appId || '').trim();
    if (
      !loaded
      || !isActive
      || !id
      || !currentTopicId
      || !isCurrentTopicEligible
      || saving
      || !grant
      || grant.status !== 'active'
      || grant.mode !== 'follow_active'
      || grant.target_session_id === currentTopicId
      || typeof api.putArtifactV2Grant !== 'function'
    ) {
      return undefined;
    }

    const rebindKey = `${id}::${currentTopicId}::${String(grant.id || '')}`;
    if (autoReboundKeyRef.current === rebindKey) return undefined;
    autoReboundKeyRef.current = rebindKey;

    let cancelled = false;
    Promise.resolve(api.putArtifactV2Grant(id, {
      topic_id: currentTopicId,
      mode: 'follow_active',
    }))
      .then((res) => {
        if (cancelled) return;
        if (res?.grant) {
          setGrant(res.grant);
        }
      })
      .catch(() => {
        // Silent auto-rebind failure must not disrupt viewing or retry in a loop.
      });

    return () => {
      cancelled = true;
    };
  }, [appId, currentTopicId, grant, isActive, isCurrentTopicEligible, loaded, saving]);

  const shouldRender = loaded && (Boolean(sessionInjection?.enabled) || Boolean(grant));
  if (!shouldRender) return null;

  const defaultMode = normalizeGrantMode(sessionInjection?.default_mode);
  const grantMode = normalizeGrantMode(grant?.mode);
  const targetLabel = grant ? resolveSessionLabel(grant, sessions) : '';
  const dotState = !grant
    ? 'ungranted'
    : grant.status === 'paused'
      ? 'paused'
      : 'active';
  const triggerLabel = !grant
    ? '未注入'
    : grant.status === 'paused'
      ? '已暂停'
      : grantMode === 'follow_active'
        ? '跟随当前'
        : targetLabel;

  const handleGrantTopic = async (targetTopicId, mode) => {
    const id = String(appId || '').trim();
    const chosenTopic = String(targetTopicId || '').trim();
    if (!id || !chosenTopic || saving || typeof api.putArtifactV2Grant !== 'function') return;
    setSaving(true);
    setError('');
    try {
      const res = await api.putArtifactV2Grant(id, {
        topic_id: chosenTopic,
        mode: normalizeGrantMode(mode),
      });
      if (res?.grant) {
        setGrant(res.grant);
      }
    } catch (err) {
      setError(err?.message || '授权更新失败，请稍后重试');
    } finally {
      setSaving(false);
    }
  };

  const handlePatchGrant = async (patch) => {
    const id = String(appId || '').trim();
    const grantId = String(grant?.id || '').trim();
    if (!id || !grantId || saving || typeof api.patchArtifactV2Grant !== 'function') return;
    setSaving(true);
    setError('');
    try {
      const res = await api.patchArtifactV2Grant(id, grantId, patch);
      if (res?.grant) {
        setGrant(res.grant);
      }
    } catch (err) {
      setError(err?.message || '授权更新失败，请稍后重试');
    } finally {
      setSaving(false);
    }
  };

  const handleModeChange = async (nextMode) => {
    if (!grant || saving) return;
    const normalized = normalizeGrantMode(nextMode);
    if (normalized === grantMode) return;
    if (
      normalized === 'follow_active'
      && grant.status === 'active'
      && isCurrentTopicEligible
      && grant.target_session_id !== currentTopicId
    ) {
      await handleGrantTopic(currentTopicId, 'follow_active');
      return;
    }
    await handlePatchGrant({ mode: normalized });
  };

  const handleRevokeGrant = async () => {
    const id = String(appId || '').trim();
    const grantId = String(grant?.id || '').trim();
    if (!id || !grantId || saving || typeof api.deleteArtifactV2Grant !== 'function') return;
    setSaving(true);
    setError('');
    try {
      await api.deleteArtifactV2Grant(id, grantId);
      setGrant(null);
      if (!sessionInjection?.enabled) {
        setOpen(false);
      }
    } catch (err) {
      setError(err?.message || '撤销授权失败，请稍后重试');
    } finally {
      setSaving(false);
    }
  };

  const hasTargetInSessions = Boolean(grant?.target_session_id)
    && sessions.some((item) => item?.topic_id === grant.target_session_id);
  const canSwitchToCurrent = Boolean(grant)
    && isCurrentTopicEligible
    && grant.target_session_id !== currentTopicId;
  const isPaused = grant?.status === 'paused';

  return (
    <div className="artifact-v2-grant-anchor" ref={anchorRef}>
      <button
        type="button"
        className="v3-tool artifact-v2-grant-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`对话注入：${triggerLabel}`}
        title={`对话注入：${triggerLabel}`}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="artifact-v2-grant-dot" data-state={dotState} aria-hidden="true" />
        <span className="artifact-v2-grant-trigger-label">{triggerLabel}</span>
      </button>

      {open && (
        <div
          className="artifact-v2-grant-popover"
          role="dialog"
          aria-label="会话注入授权"
        >
          {!grant ? (
            <>
              <div className="artifact-v2-grant-head">
                <p className="artifact-v2-grant-title">对话注入</p>
                {sessionInjection?.reason && (
                  <p className="artifact-v2-grant-reason">{sessionInjection.reason}</p>
                )}
              </div>
              <button
                type="button"
                className="artifact-v2-grant-primary-btn"
                disabled={saving || !isCurrentTopicEligible}
                onClick={() => handleGrantTopic(currentTopicId, defaultMode)}
              >
                允许注入当前对话
              </button>
              {!isCurrentTopicEligible && (
                <>
                  <p className="artifact-v2-grant-hint">
                    {sessions.length > 0
                      ? '当前对话不支持注入，可选择下方助手对话授权。'
                      : '当前对话不支持注入，暂无可授权的助手对话。'}
                  </p>
                  {sessions.length > 0 && (
                    <div className="artifact-v2-grant-field">
                      <label className="artifact-v2-grant-field-label" htmlFor="artifact-v2-grant-fallback-select">
                        选择助手对话
                      </label>
                      <select
                        id="artifact-v2-grant-fallback-select"
                        className="artifact-v2-grant-select"
                        aria-label="选择助手对话"
                        value={fallbackTopicId}
                        disabled={saving}
                        onChange={(event) => setFallbackTopicId(event.target.value)}
                      >
                        {sessions.map((item) => (
                          <option key={item.topic_id} value={item.topic_id}>
                            {item.name || item.topic_id}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="artifact-v2-grant-secondary-btn"
                        disabled={saving || !fallbackTopicId}
                        onClick={() => handleGrantTopic(fallbackTopicId, defaultMode)}
                      >
                        允许注入所选对话
                      </button>
                    </div>
                  )}
                </>
              )}
            </>
          ) : (
            <>
              <div className="artifact-v2-grant-head">
                <p className="artifact-v2-grant-title">对话注入</p>
                <p className="artifact-v2-grant-subtitle">
                  {isPaused ? `已暂停 · ${targetLabel}` : `注入目标：${targetLabel}`}
                </p>
              </div>

              <div className="artifact-v2-grant-segments" role="group" aria-label="注入模式">
                <button
                  type="button"
                  className="artifact-v2-grant-segment"
                  aria-pressed={grantMode === 'follow_active'}
                  disabled={saving}
                  onClick={() => handleModeChange('follow_active')}
                >
                  跟随当前对话
                </button>
                <button
                  type="button"
                  className="artifact-v2-grant-segment"
                  aria-pressed={grantMode === 'pinned_session'}
                  disabled={saving}
                  onClick={() => handleModeChange('pinned_session')}
                >
                  固定会话
                </button>
              </div>

              {canSwitchToCurrent && (
                <button
                  type="button"
                  className="artifact-v2-grant-secondary-btn"
                  disabled={saving}
                  onClick={() => handleGrantTopic(currentTopicId, grantMode)}
                >
                  切换到当前对话
                </button>
              )}

              {grantMode === 'pinned_session' && (
                <div className="artifact-v2-grant-field">
                  <label className="artifact-v2-grant-field-label" htmlFor="artifact-v2-grant-session-select">
                    绑定对话
                  </label>
                  <select
                    id="artifact-v2-grant-session-select"
                    className="artifact-v2-grant-select"
                    aria-label="绑定对话"
                    value={String(grant.target_session_id || '')}
                    disabled={saving || sessions.length === 0}
                    onChange={(event) => {
                      const nextTopic = event.target.value;
                      if (nextTopic && nextTopic !== grant.target_session_id) {
                        void handleGrantTopic(nextTopic, 'pinned_session');
                      }
                    }}
                  >
                    {!hasTargetInSessions && grant.target_session_id && (
                      <option value={grant.target_session_id}>{targetLabel}</option>
                    )}
                    {sessions.map((item) => (
                      <option key={item.topic_id} value={item.topic_id}>
                        {item.name || item.topic_id}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="artifact-v2-grant-footer">
                <button
                  type="button"
                  className="artifact-v2-grant-link-btn"
                  disabled={saving}
                  onClick={() => handlePatchGrant({ status: isPaused ? 'active' : 'paused' })}
                >
                  {isPaused ? '恢复注入' : '暂停注入'}
                </button>
                <button
                  type="button"
                  className="artifact-v2-grant-link-btn is-danger"
                  disabled={saving}
                  onClick={handleRevokeGrant}
                >
                  撤销授权
                </button>
              </div>
            </>
          )}
          {error && <p className="artifact-v2-grant-error" role="alert">{error}</p>}
        </div>
      )}
    </div>
  );
}
