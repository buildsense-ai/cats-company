import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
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
  const [freshContextKey, setFreshContextKey] = useState('');
  const [sessionInjection, setSessionInjection] = useState(null);
  const [grant, setGrant] = useState(null);
  const [sessions, setSessions] = useState([]);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [fallbackTopicId, setFallbackTopicId] = useState('');
  const [popoverStyle, setPopoverStyle] = useState(null);
  const anchorRef = useRef(null);
  const popoverRef = useRef(null);
  const autoReboundKeyRef = useRef('');
  const autoRebindAbortRef = useRef(null);
  const loadedAppIdRef = useRef('');
  const activeAppIdRef = useRef('');
  const mountedRef = useRef(true);
  const mutationSeqRef = useRef(0);
  const fallbackSelectId = useId();
  const sessionSelectId = useId();

  const normalizedAppId = String(appId || '').trim();
  const currentTopicId = String(topicId || '').trim();
  activeAppIdRef.current = normalizedAppId;

  const abortAutoRebind = () => {
    if (autoRebindAbortRef.current) {
      autoRebindAbortRef.current.abort();
      autoRebindAbortRef.current = null;
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortAutoRebind();
    };
  }, []);

  useEffect(() => {
    abortAutoRebind();
    mutationSeqRef.current += 1;
    setSaving(false);
  }, [normalizedAppId]);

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

  useLayoutEffect(() => {
    if (!open || typeof window === 'undefined') {
      setPopoverStyle(null);
      return undefined;
    }
    const updatePosition = () => {
      const rect = anchorRef.current?.getBoundingClientRect?.();
      if (!rect || (rect.width === 0 && rect.height === 0 && rect.top === 0 && rect.right === 0)) {
        setPopoverStyle({ top: 58, right: 16 });
        return;
      }
      const viewportWidth = window.innerWidth || document.documentElement?.clientWidth || 1280;
      const right = Math.max(12, Math.round(viewportWidth - rect.right));
      const top = Math.max(12, Math.round(rect.bottom + 6));
      setPopoverStyle({ top, right });
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const handleMouseDown = (event) => {
      const insideAnchor = anchorRef.current && anchorRef.current.contains(event.target);
      const insidePopover = popoverRef.current && popoverRef.current.contains(event.target);
      if (!insideAnchor && !insidePopover) {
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
    const reqTopicId = String(topicId || '').trim();
    setFreshContextKey('');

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

    const requestContextKey = `${id}|${reqTopicId}|${reloadKey || 0}`;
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
        setFreshContextKey(requestContextKey);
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
  }, [appId, topicId, isActive, reloadKey]);

  const expectedContextKey = normalizedAppId && isActive
    ? `${normalizedAppId}|${currentTopicId}|${reloadKey || 0}`
    : '';
  const isCurrentTopicEligible = Boolean(currentTopicId)
    && sessions.some((item) => item?.topic_id === currentTopicId);

  useEffect(() => {
    const id = normalizedAppId;
    if (
      !loaded
      || !isActive
      || !id
      || !expectedContextKey
      || freshContextKey !== expectedContextKey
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

    abortAutoRebind();
    const controller = new AbortController();
    autoRebindAbortRef.current = controller;
    let cancelled = false;

    Promise.resolve(api.putArtifactV2Grant(id, {
      topic_id: currentTopicId,
      mode: 'follow_active',
    }, { signal: controller.signal }))
      .then((res) => {
        if (autoRebindAbortRef.current === controller) {
          autoRebindAbortRef.current = null;
        }
        if (
          cancelled
          || controller.signal.aborted
          || !mountedRef.current
          || activeAppIdRef.current !== id
        ) {
          return;
        }
        if (res?.grant) {
          setGrant(res.grant);
        }
      })
      .catch(() => {
        if (autoRebindAbortRef.current === controller) {
          autoRebindAbortRef.current = null;
        }
        // Silent auto-rebind failure must not disrupt viewing or retry in a loop.
      });

    return () => {
      cancelled = true;
      controller.abort();
      if (autoRebindAbortRef.current === controller) {
        autoRebindAbortRef.current = null;
      }
    };
  }, [
    currentTopicId,
    expectedContextKey,
    freshContextKey,
    grant,
    isActive,
    isCurrentTopicEligible,
    loaded,
    normalizedAppId,
    saving,
  ]);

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

  const runGrantMutation = async (fn, { onSuccess, fallbackError }) => {
    const requestAppId = normalizedAppId;
    if (!requestAppId || saving) return;
    abortAutoRebind();
    const seq = mutationSeqRef.current + 1;
    mutationSeqRef.current = seq;
    const isCurrent = () => (
      mountedRef.current
      && activeAppIdRef.current === requestAppId
      && mutationSeqRef.current === seq
    );
    setSaving(true);
    setError('');
    try {
      const res = await fn(requestAppId);
      if (!isCurrent()) return;
      onSuccess?.(res);
    } catch (err) {
      if (!isCurrent()) return;
      setError(err?.message || fallbackError);
    } finally {
      if (isCurrent()) {
        setSaving(false);
      }
    }
  };

  const handleGrantTopic = async (targetTopicId, mode) => {
    const chosenTopic = String(targetTopicId || '').trim();
    if (!chosenTopic || typeof api.putArtifactV2Grant !== 'function') return;
    await runGrantMutation(
      (requestAppId) => api.putArtifactV2Grant(requestAppId, {
        topic_id: chosenTopic,
        mode: normalizeGrantMode(mode),
      }),
      {
        onSuccess: (res) => {
          if (res?.grant) {
            setGrant(res.grant);
          }
        },
        fallbackError: '授权更新失败，请稍后重试',
      },
    );
  };

  const handlePatchGrant = async (patch) => {
    const grantId = String(grant?.id || '').trim();
    if (!grantId || typeof api.patchArtifactV2Grant !== 'function') return;
    await runGrantMutation(
      (requestAppId) => api.patchArtifactV2Grant(requestAppId, grantId, patch),
      {
        onSuccess: (res) => {
          if (res?.grant) {
            setGrant(res.grant);
          }
        },
        fallbackError: '授权更新失败，请稍后重试',
      },
    );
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
    const grantId = String(grant?.id || '').trim();
    if (!grantId || typeof api.deleteArtifactV2Grant !== 'function') return;
    await runGrantMutation(
      (requestAppId) => api.deleteArtifactV2Grant(requestAppId, grantId),
      {
        onSuccess: () => {
          setGrant(null);
          if (!sessionInjection?.enabled) {
            setOpen(false);
          }
        },
        fallbackError: '撤销授权失败，请稍后重试',
      },
    );
  };

  const hasTargetInSessions = Boolean(grant?.target_session_id)
    && sessions.some((item) => item?.topic_id === grant.target_session_id);
  const canSwitchToCurrent = Boolean(grant)
    && isCurrentTopicEligible
    && grant.target_session_id !== currentTopicId;
  const isPaused = grant?.status === 'paused';

  const popoverContent = open ? (
    <div
      ref={popoverRef}
      className="artifact-v2-grant-popover"
      role="dialog"
      aria-label="会话注入授权"
      style={popoverStyle || undefined}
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
                  <label className="artifact-v2-grant-field-label" htmlFor={fallbackSelectId}>
                    选择助手对话
                  </label>
                  <select
                    id={fallbackSelectId}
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
              <label className="artifact-v2-grant-field-label" htmlFor={sessionSelectId}>
                绑定对话
              </label>
              <select
                id={sessionSelectId}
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
  ) : null;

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

      {popoverContent && (typeof document !== 'undefined' && document.body
        ? createPortal(popoverContent, document.body)
        : popoverContent)}
    </div>
  );
}
