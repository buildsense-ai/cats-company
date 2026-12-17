import { useDeviceAliases } from '../utils/device-aliases';
import { Cloud, Monitor, Pencil, Check } from 'lucide-react';
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import GroupDeviceSharing from './group-device-sharing';
import { AnchoredGuideLoupe } from './guide-loupe';
import useFirstUseTip from '../utils/use-first-use-tip';
import { isDesktopDevice } from './catsco-desktop-shared';
import { createPortal } from 'react-dom';
import { Laptop, RefreshCw, X } from './desktop-icons';
import { api, getAuthRevision, getToken, isCurrentAuthSession } from '../api';
import LoadingState from './loading-state';
import '../css/conversation-device-picker.css';

export default function ConversationDevicePicker({
  topicId, activeAgent, onOpen, embedded = false, groupSharing = topicId?.startsWith('grp_'),
  userId, draftDeviceId = '', onDraftDeviceChange, connectButton, onConfirmed,
  tourStep, onTourStep, onTourFinish, connectButtonRef,
}) {
  const agentId = activeAgent?.uid || activeAgent?.id;
  if (!topicId && !embedded) return null;
  if (groupSharing) return <GroupDeviceSharing key={topicId} topicId={topicId} onOpen={onOpen} embedded={embedded} />;
  if (topicId && !agentId) return embedded ? <div className="cc-device-selection"><p>尚未确定此任务的助手。</p>{connectButton}</div> : null;
  return <DevicePicker key={`${userId}:${topicId}:${agentId}`} topicId={topicId} agentId={agentId} onOpen={onOpen} embedded={embedded}
    tourStep={tourStep} onTourStep={onTourStep} onTourFinish={onTourFinish} connectButtonRef={connectButtonRef}
    connectButton={connectButton} onConfirmed={onConfirmed} userId={userId} draftDeviceId={draftDeviceId} onDraftDeviceChange={onDraftDeviceChange}
    agentName={activeAgent?.display_name || activeAgent?.name || activeAgent?.username || String(agentId || '')} />;
}

function taskDeviceSnapshot(snapshot, userId) {
  const uid = String(userId || '').replace(/^usr/, '');
  const devices = snapshot.devices || [];
  const selectedOwner = String(snapshot.selected_owner_uid || '');
  const ownerOf = device => String(device.ownerUserId || '').replace(/^usr/, '');
  let foreignSelection = '';
  if (uid && selectedOwner && selectedOwner !== uid && snapshot.selected_device_id) {
    const selected = devices.find(device => device.deviceId === snapshot.selected_device_id && ownerOf(device) === selectedOwner);
    foreignSelection = selected?.displayName || snapshot.selected_device_id;
  }
  return {
    ...snapshot, foreignSelection,
    devices: devices.filter(device => !uid || !device.ownerUserId || ownerOf(device) === uid),
  };
}

function DevicePicker({ topicId, agentId, agentName, onOpen, embedded, userId, draftDeviceId, onDraftDeviceChange, connectButton, onConfirmed, tourStep, onTourStep, onTourFinish, connectButtonRef }) {
  const [snapshot, setSnapshot] = useState(null);
  const tide = document.documentElement.dataset.theme === 'tide';
  const [editing, edit] = useState(null);
  const [alias, typeAlias] = useState('');
  const [draft, setDraft] = useState('');
  const [open, setOpen] = useState(false);
  const {names,status:aliasStatus,saving:aliasBusy,save:saveAlias} = useDeviceAliases(userId,tide && (embedded || open));
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const deviceChangeSource = useRef({});
  const trigger = useRef(null);
  const dialog = useRef(null);
  const titleId = useId();
  const listRef = useRef(null);
  const refreshRef = useRef(null);
  const restoreAfterRefresh = useRef(false);
  useEffect(() => {
    if (!busy && restoreAfterRefresh.current) {
      restoreAfterRefresh.current = false;
      (listRef.current?.querySelector('input:checked:enabled') || refreshRef.current)?.focus({ preventScroll: true });
    }
  }, [busy]);
  const cloudLabelRef = useRef(null);
  const [guideAvailable, dismissGuide] = useFirstUseTip('task-device', userId);

  const load = useCallback(async () => {
    const seq = ++sequence.current;
    const token = getToken(), authRevision = getAuthRevision();
    const current = () => sequence.current === seq && isCurrentAuthSession(token, authRevision);
    setBusy(true);
    setError('');
    try {
      const response = topicId ? await api.getConversationDevice(topicId, agentId) : await api.getDevices();
      const next = taskDeviceSnapshot(topicId ? response : {
        selected_device_id: draftDeviceId, devices: (response.devices || []).filter(isDesktopDevice),
      }, userId);
      if (!current()) return;
      setSnapshot(next);
      setDraft(next.foreignSelection ? null : next.selected_device_id || '');
    } catch {
      if (!current()) return;
      setSnapshot(null);
      setDraft('');
      setError('暂时无法读取设备状态，请刷新重试。');
    } finally {
      if (current()) setBusy(false);
    }
  }, [topicId, agentId, draftDeviceId, userId]);

  useEffect(() => {
    void load();
    const onAuth = () => {
      ++sequence.current;
      setSnapshot(null); setDraft(''); setOpen(false); setBusy(false); setError('');
      if (getToken()) void load();
    };
    const onDevicesChanged = (event) => {
      // The confirming picker already has the authoritative response. Notify
      // other pickers without reloading and overwriting its own selection.
      if (event.detail?.source !== deviceChangeSource.current) void load();
    };
    window.addEventListener('cc:auth-changed', onAuth);
    window.addEventListener('cc:devices-changed', onDevicesChanged);
    return () => {
      ++sequence.current;
      window.removeEventListener('cc:auth-changed', onAuth);
      window.removeEventListener('cc:devices-changed', onDevicesChanged);
    };
  }, [load]);

  useEffect(() => {
    if (open || busy || embedded) return undefined;
    const refresh = () => { if (getToken()) void load(); };
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [open, busy, embedded, load]);

  useEffect(() => {
    if (!open || embedded || onOpen) return undefined;
    dialog.current?.focus();
    const onKey = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); setOpen(false); }
      if (event.key !== 'Tab') return;
      const controls = [...(dialog.current?.querySelectorAll('button:not(:disabled), input:not(:disabled)') || [])];
      const first = controls[0], last = controls[controls.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) {
        event.preventDefault(); last?.focus();
      } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialog.current)) {
        event.preventDefault(); first?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); trigger.current?.focus(); };
  }, [open, embedded, onOpen]);

  const savedChoice = snapshot?.foreignSelection ? null : snapshot?.selected_device_id || '';
  const changed = draft !== savedChoice || (draft && snapshot?.status === 'automatic');
  const available = draft === '' || snapshot?.devices.some(device => device.deviceId === draft && device.routable);
  const canConfirm = snapshot && !busy && changed && available && snapshot.status !== 'choose_agent' && (topicId || onDraftDeviceChange);
  const confirm = async () => {
    if (!canConfirm) return;
    if (!topicId) {
      if (onDraftDeviceChange && onDraftDeviceChange(draft) !== false) { dismissGuide(); onConfirmed?.(); }
      return;
    }
    const seq = ++sequence.current;
    const token = getToken(), authRevision = getAuthRevision();
    const current = () => sequence.current === seq && isCurrentAuthSession(token, authRevision);
    setBusy(true); setError('');
    try {
      const next = taskDeviceSnapshot(await api.confirmConversationDevice(topicId, agentId, draft, snapshot.revision), userId);
      if (!current()) return;
      setSnapshot(next); setDraft(next.foreignSelection ? null : next.selected_device_id || ''); setOpen(next.notice?.pending === true);
      dismissGuide();
      if (next.notice?.pending) setError('设备已保存，对话提示暂未确认，请刷新对话核对。');
      if (!next.notice?.pending) onConfirmed?.();
      if (embedded) window.dispatchEvent(new CustomEvent('cc:devices-changed', { detail: { source: deviceChangeSource.current } }));
    } catch {
      if (!current()) return;
      // A timeout may have committed, or another tab may have selected a
      // different computer. Never resubmit a switch without user confirmation.
      setSnapshot(null);
      setError('未能确认选择结果，可能设备状态或选择已变化。请先刷新，再确认；不会自动重试切换。');
    } finally {
      if (current()) setBusy(false);
    }
  };

  const selected = snapshot?.devices?.find((device) => device.deviceId === snapshot.selected_device_id);
  const cloudDefaultLabel = tide && names.$cloud || '云端';
  const label = !snapshot ? (busy ? '读取中' : '状态待确认')
    : snapshot.status === 'choose_agent' ? '按 Bot 选择'
    : ['unspecified', 'needs_selection'].includes(snapshot.status) ? cloudDefaultLabel
    : snapshot.status === 'unavailable' ? `${selected?.displayName || snapshot.selected_device_id} · 离线`
      : selected?.displayName || selected?.deviceId || '请选择';
  const description = `默认设备${agentId ? `（${snapshot?.agent_name || agentName}）` : ''}：${label}`;
  const showGuide = !tide && !tourStep && guideAvailable && !busy && !error && snapshot && draft !== null && available
    && snapshot.status !== 'choose_agent';
  const content = <>
    <div className="cc-device-selection-heading">
      <span>{snapshot?.agent_name || agentName || '本次任务'}可用的设备</span>
      <button type="button" ref={refreshRef} className="cc-device-refresh" disabled={busy} aria-label="刷新设备列表" title="刷新设备列表" onClick={() => { restoreAfterRefresh.current = true; void load(); }}><RefreshCw size={16} aria-hidden="true" /></button>
    </div>
    {tourStep === 'connect' && <AnchoredGuideLoupe anchorRef={connectButtonRef} step="device-connect"
      description="想把这台电脑加进列表？从「连接本机」开始。"
      onDismiss={onTourFinish} />}
    <div className="cc-computer-list-region" data-loading-region="" aria-busy={busy}>
      {busy && !snapshot
        ? <LoadingState kind="connect" className="cc-computer-list-loading" label="正在读取设备" compact />
        : <div data-loading-content="">
          {snapshot?.status === 'choose_agent' && <p>尚未确定此任务的助手。</p>}
          {error && <p role="alert" className="cc-device-error">{error}</p>}
          <div ref={listRef} className="cc-device-list" role="group" aria-label="我的设备">
            {snapshot && snapshot.status !== 'choose_agent' && <label className="cc-device-option">
              <input type="radio" name={titleId} value="" checked={draft === ''}
                disabled={busy} onChange={() => setDraft('')} />
              {tide && <Cloud size={21}/>}<span><strong><span ref={cloudLabelRef}>{cloudDefaultLabel}</span></strong></span>
            </label>}
            {snapshot?.foreignSelection && <label className="cc-device-option">
              <input type="radio" name={titleId} checked={draft === null} disabled />
              <span><strong>{snapshot.foreignSelection}</strong></span><span>已共享</span>
            </label>}
            {snapshot?.selected_device_id && !snapshot.foreignSelection && !selected && <label className="cc-device-option">
              <input type="radio" name={titleId} checked={draft === snapshot.selected_device_id} disabled />
              <span><strong>{snapshot.selected_device_id}</strong></span><span>不可用</span>
            </label>}
            {(snapshot?.devices || []).map((device) => {
              const name = device.displayName || device.deviceId;
              const duplicate = snapshot.devices.some(other => other.deviceId !== device.deviceId && (other.displayName || other.deviceId) === name);
              return <label key={device.deviceId} className="cc-device-option" title={device.deviceId}>
                <input type="radio" name={titleId} value={device.deviceId} checked={draft === device.deviceId}
                  disabled={busy || !device.routable} onChange={() => setDraft(device.deviceId)} />
                {tide && <Monitor size={21}/>}<span><strong>{tide && names[device.deviceId] || name}</strong>{tide && names[device.deviceId] && <small>{name}</small>}{duplicate && <small>{device.deviceId}</small>}</span>
                <span>{device.routable ? '在线' : '离线'}</span>
              </label>;
            })}
          </div>
          {tide && snapshot && draft !== null && snapshot.status !== 'choose_agent' &&
            <div className="q-alias">
              {editing === draft ? <>
                <input aria-label="设备别名" maxLength={24} autoFocus value={alias} placeholder="留空恢复原名"
                  onChange={e => typeAlias(e.target.value)} onKeyDown={e => {
                    if (e.key === 'Escape') { e.stopPropagation(); edit(null); }
                    if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.nextElementSibling.click(); }
                  }}/>
                <button type="button" disabled={aliasBusy || aliasStatus === '读取中'} onClick={async () => {
                  if (await saveAlias(draft || '$cloud',alias)) edit(null);
                }}><Check size={15}/>保存</button>
                <button type="button" onClick={() => edit(null)}>取消</button>
              </> : <button type="button" onClick={() => { typeAlias(names[draft || '$cloud'] || ''); edit(draft); }}>
                <Pencil size={13}/>重命名所选设备</button>}
              <small aria-live="polite">{aliasBusy ? '保存中…' : aliasStatus}</small>
            </div>}
          {showGuide && <AnchoredGuideLoupe anchorRef={cloudLabelRef} step="device-choice"
            description={snapshot.devices?.length ? '默认使用云端。要处理电脑上的文件，请选择对应的电脑。' : '现在可用云端。想整理桌面时，点「连接本机」。'}
            onDismiss={() => {
              listRef.current?.querySelector('input:checked:enabled')?.focus({ preventScroll: true });
              dismissGuide();
            }} />}
          {tourStep === 'environment' && snapshot && snapshot.status !== 'choose_agent' &&
            <AnchoredGuideLoupe anchorRef={cloudLabelRef} step="device-environment"
              description="用云端就能写文案、做 PPT，需要桌面文件时再选电脑。"
              onNext={() => onTourStep('connect')} onDismiss={() => onTourStep('skipped')} />}
          {snapshot && snapshot.status !== 'choose_agent' && !snapshot.devices?.length && <p className="cc-device-note">暂无已连接的电脑</p>}
          {snapshot?.status === 'unavailable' && <p className="cc-device-note" role="status">已选设备不可用</p>}
          {snapshot && snapshot.status !== 'choose_agent' && draft !== null && available && <p className="cc-device-note cc-guide-device-note">
            <span aria-live="polite">{changed ? '确认后，' : ''}{draft ? `此任务的设备操作将交给「${(tide && names[draft]) || snapshot.devices.find(device => device.deviceId === draft)?.displayName || draft}」。` : '此任务的设备操作使用云端环境。'}</span>
          </p>}
        </div>}
    </div>
    <footer className="cc-task-device-actions">{connectButton}
      {snapshot?.status !== 'choose_agent' && <button type="button" className="oc-btn oc-btn-primary" disabled={!canConfirm} onClick={() => void confirm()}>确认</button>}
    </footer>
  </>;
  if (embedded) return <section className="cc-device-selection" aria-label="当前对话的设备">{content}</section>;
  return <>
    <button ref={trigger} type="button" className="v3-action-btn cc-device-trigger" aria-haspopup="dialog" aria-expanded={onOpen ? undefined : open}
      title={description} aria-label={description} onClick={() => { if (onOpen) onOpen(); else { setOpen(true); void load(); } }}>
      <Laptop size={16} aria-hidden="true" />
    </button>
    {open && createPortal(<div className="cc-device-backdrop" onClick={(event) => { if (event.target === event.currentTarget) setOpen(false); }}>
      <section ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={titleId} className="cc-device-dialog">
        <header><h2 id={titleId}>设备</h2><button type="button" aria-label="关闭设备选择" onClick={() => setOpen(false)}><X size={18} /></button></header>
        {content}
      </section>
    </div>, document.body)}
  </>;
}
