import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ExternalLink, MessageSquare, Pencil, X } from 'lucide-react';
import { api, getAuthRevision } from '../api';
import {
  artifactOpenBindingUsable, createGatewayAnnotationHost, GATEWAY_ANNOTATIONS_CONTRACT,
  normalizeArtifactOpenBinding, normalizeGatewayAnnotations,
} from '../gateway-annotations';
import useDialogBehavior from '../utils/use-dialog-behavior';
import { ownedScreenshotBlock, screenshotFile, screenshotWarnings } from '../utils/gateway-annotation-screenshots';
import { GatewayAnnotationPopover } from '../widgets/cloud-artifacts-panel';
import ArtifactAnnotationPermissions from '../widgets/artifact-annotation-permissions';

function RequestAnnotation({ title, onSubmit, onClose }) {
  const target = useRef(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const close = () => { if (!busy) onClose(); };
  useDialogBehavior(target, { onClose: close, initialFocus: 'heading' });
  return createPortal(<div className="cc-app-editor-backdrop" onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <section className="cc-app-editor" ref={target} role="dialog" aria-modal="true" aria-labelledby="cc-app-annotation-request">
      <header><h2 id="cc-app-annotation-request" className="cc-dialog-reading-focus" tabIndex={-1}>申请批注 · {title}</h2>
        <button type="button" className="cc-app-editor-close" aria-label="关闭申请" onClick={close}><X size={18} /></button>
      </header>
      <p className="cc-app-editor-hint">应用所有者通过后，你就能在这个应用里提交批注。</p>
      <form onSubmit={async event => {
        event.preventDefault();
        if (busy) return;
        setBusy(true);
        setError('');
        try { await onSubmit(note.trim()); }
        catch { setError('申请暂时无法提交，请重试。'); }
        finally { setBusy(false); }
      }}>
        <label>申请说明（选填）<textarea rows={3} maxLength={500} value={note} onChange={event => setNote(event.target.value)} /></label>
        {error && <p className="cc-app-editor-error" role="alert">{error}</p>}
        <footer><button type="button" disabled={busy} onClick={close}>取消</button>
          <button type="submit" disabled={busy}>{busy ? '正在提交…' : '提交申请'}</button>
        </footer>
      </form>
    </section>
  </div>, document.body);
}

const deniedStates = { denied: '申请未通过', revoked: '批注授权已撤销' };

export default function ArtifactReviewViewer({ app, onBack, onOpenWindow, footer, dedicated = false }) {
  const id = app.id;
  const [title, setTitle] = useState(app.title || id);
  const [url, setURL] = useState(app.viewerURL || '');
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [access, setAccess] = useState('');
  const [requestOpen, setRequestOpen] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [mode, setMode] = useState(false);
  const [capture, setCapture] = useState(null);
  const [notice, setNotice] = useState('');
  const [conversationOpen, setConversationOpen] = useState(false);
  const [messages, setMessages] = useState(null);
  const [messageError, setMessageError] = useState(false);
  const iframe = useRef(null);
  const host = useRef(null);
  const binding = useRef(null);
  const captureRef = useRef(null);
  const wantsMode = useRef(false);
  const active = useRef(false);
  const connectingRef = useRef(false);
  const timers = useRef([]);
  const authority = useRef(getAuthRevision()).current;

  const clearTimers = useCallback(() => {
    timers.current.forEach(timer => window.clearTimeout(timer));
    timers.current = [];
  }, []);
  const stop = useCallback(() => {
    wantsMode.current = false;
    host.current?.setMode('off');
    captureRef.current = null;
    setCapture(null);
    setMode(false);
  }, []);
  const retire = useCallback(() => {
    const open = binding.current?.openBinding;
    binding.current = null;
    if (open) void api.revokeArtifactOpenBinding(open.open_ref).catch(() => {});
    host.current?.deactivate();
    clearTimers();
  }, [clearTimers]);

  const loadAccess = useCallback(async ({ signal, quiet } = {}) => {
    try {
      const result = await api.getArtifactReviewAccess(id, { signal, timeoutMs: 10000 });
      if (!signal?.aborted && active.current) {
        setAccess(result.status);
        if (result.app?.title) setTitle(result.app.title);
      }
      return result;
    } catch (error) {
      if (!signal?.aborted && active.current && !quiet) {
        setAccess(error.status === 404 ? 'unavailable' : 'error');
      }
      return null;
    }
  }, [id]);

  useEffect(() => {
    active.current = true;
    const controller = new AbortController();
    const bridge = createGatewayAnnotationHost({
      getBinding: () => artifactOpenBindingUsable(binding.current?.openBinding) ? binding.current : null,
      onReady: () => {
        clearTimers();
        connectingRef.current = false;
        setConnecting(false);
        if (wantsMode.current && bridge.setMode('select')) {
          setMode(true);
          setNotice('点击元素或拖框选择批注位置。');
        }
      },
      onSelection: (selection, page) => {
        const previous = captureRef.current;
        const next = { ...selection, frame: iframe.current, page, document: bridge.sessionToken,
          openRef: binding.current?.openBinding.open_ref, body: previous?.body || '' };
        captureRef.current = next;
        setCapture(next);
      },
      onModeChange: value => {
        if (value === 'off') {
          wantsMode.current = false;
          captureRef.current = null;
          setCapture(null);
          setMode(false);
          setNotice('');
        }
      },
      onPageChange: () => {
        if (captureRef.current) {
          captureRef.current = { ...captureRef.current, invalidated: true };
          setCapture(captureRef.current);
        }
      },
    });
    host.current = bridge;
    window.addEventListener('message', bridge.handleWindowMessage);
    void loadAccess({ signal: controller.signal });
    return () => {
      active.current = false;
      controller.abort();
      window.removeEventListener('message', bridge.handleWindowMessage);
      bridge.dispose();
      retire();
    };
  }, [loadAccess, retire, clearTimers]);
  useEffect(() => {
    if (app.viewerURL) return;
    let cancelled = false;
    async function openPreview() {
      try {
        const result = await api.requestArtifactLaunch({ app: id });
        if (!result.launch_url) throw new Error('missing launch URL');
        if (!cancelled) setURL(result.launch_url);
      } catch {
        if (!cancelled) setPreviewFailed(true);
      }
    }
    void openPreview();
    return () => { cancelled = true; };
  }, [app.viewerURL, id, previewAttempt]);

  const approved = access === 'owner' || access === 'approved';
  useEffect(() => {
    if (approved) return;
    if (binding.current) { retire(); stop(); setConnecting(false); connectingRef.current = false; }
    setConversationOpen(false);
    setMessages(null);
  }, [approved, retire, stop]);
  useEffect(() => {
    if (!access || access === 'error' || access === 'unavailable') return;
    const controller = new AbortController();
    const refresh = () => { if (!document.hidden) void loadAccess({ signal: controller.signal, quiet: true }); };
    const interval = window.setInterval(refresh, access === 'pending' ? 5000 : 15000);
    window.addEventListener('focus', refresh);
    return () => {
      controller.abort();
      window.removeEventListener('focus', refresh);
      window.clearInterval(interval);
    };
  }, [access, approved, loadAccess]);

  const loadConversation = useCallback(async signal => {
    try {
      const result = await api.getArtifactAnnotationConversation(id, { signal, timeoutMs: 10000 });
      if (!signal?.aborted && active.current) { setMessages(result.messages || []); setMessageError(false); }
    } catch (error) {
      if (signal?.aborted || !active.current) return;
      if (error.status === 403) {
        setMessages(null);
        void loadAccess();
      } else setMessageError(true);
    }
  }, [id, loadAccess]);
  useEffect(() => {
    if (!approved || !conversationOpen) return;
    const controller = new AbortController();
    const refresh = () => { if (!document.hidden) void loadConversation(controller.signal); };
    refresh();
    const interval = window.setInterval(refresh, 6000);
    return () => { controller.abort(); window.clearInterval(interval); };
  }, [approved, conversationOpen, loadConversation]);

  async function start() {
    if (mode) { stop(); setNotice(''); return; }
    if (connectingRef.current || !approved) return;
    if (artifactOpenBindingUsable(binding.current?.openBinding) && host.current?.readyCapabilities().length) {
      wantsMode.current = true;
      if (host.current.setMode('select')) { setMode(true); setNotice('点击元素或拖框选择批注位置。'); }
      return;
    }
    retire();
    wantsMode.current = true;
    connectingRef.current = true;
    setConnecting(true);
    setNotice('');
    try {
      const result = await api.requestArtifactLaunch({ app: id, annotation_review: true });
      const open = normalizeArtifactOpenBinding(result.open_binding);
      if (!active.current || getAuthRevision() !== authority) {
        if (open) void api.revokeArtifactOpenBinding(open.open_ref).catch(() => {});
        return;
      }
      if (!open || open.app_id !== id || !artifactOpenBindingUsable(open)
        || new URL(result.launch_url).origin !== open.app_origin) {
        if (open) void api.revokeArtifactOpenBinding(open.open_ref).catch(() => {});
        throw Error('无法连接批注会话。');
      }
      binding.current = { openBinding: open, appId: id, agentUid: open.agent_uid, url: open.app_origin, frame: iframe.current };
      setURL(result.launch_url);
      timers.current = [window.setTimeout(() => {
        if (!connectingRef.current) return;
        retire();
        connectingRef.current = false;
        setConnecting(false);
        setNotice('应用批注暂时未就绪，请重试。');
      }, 9000)];
    } catch (error) {
      if (!active.current) return;
      connectingRef.current = false;
      setConnecting(false);
      if (error.status === 403) void loadAccess();
      else setNotice('暂时无法连接批注会话，请重试。');
    }
  }

  function setupFrame() {
    if (!binding.current) return;
    if (captureRef.current) {
      captureRef.current = { ...captureRef.current, invalidated: true };
      setCapture(captureRef.current);
    }
    setMode(false);
    binding.current.frame = iframe.current;
    host.current?.connect();
    for (const after of [180, 500, 1200]) timers.current.push(window.setTimeout(() => host.current?.retransmit(), after));
  }
  function assertCurrent(item) {
    const open = binding.current?.openBinding;
    const page = host.current?.page;
    if (!artifactOpenBindingUsable(open) || item.openRef !== open.open_ref || item.document !== host.current?.sessionToken
      || item.invalidated || captureRef.current !== item || getAuthRevision() !== authority
      || item.page?.path !== page?.path || item.page?.revision !== page?.revision) {
      throw Error('批注位置已失效，请重新选择。');
    }
    return open;
  }
  const screenshot = useCallback(async (item, signal) => {
    if (captureRef.current !== item || item.document !== host.current?.sessionToken) throw Error('请重新选择批注位置。');
    const result = await host.current.captureScreenshot({ selectionId: item.id, page: item.page, signal });
    return { screenshots: result.screenshots, warnings: screenshotWarnings(result.warnings) };
  }, []);

  async function send(item, text, screenshots) {
    const open = assertCurrent(item);
    const metadata = normalizeGatewayAnnotations({
      contract_version: GATEWAY_ANNOTATIONS_CONTRACT, app_id: id, agent_uid: open.agent_uid, page: item.page,
      annotations: [{ id: item.id, kind: item.kind, label: item.label || '', body: text, target: item.target }],
    });
    if (!metadata) throw Error('批注内容超出限制，请缩短后重试。');
    const blocks = [];
    item.uploads ||= new Map();
    for (const image of screenshots?.screenshots || []) {
      assertCurrent(item);
      if (!item.uploads.has(image.data_url)) {
        const upload = await api.uploadFile(screenshotFile(image), 'image');
        item.uploads.set(image.data_url, ownedScreenshotBlock(upload, image));
      }
      blocks.push(item.uploads.get(image.data_url));
    }
    assertCurrent(item);
    if (item.clientMessage?.text !== text) item.clientMessage = { text, id: globalThis.crypto.randomUUID() };
    try {
      await api.sendArtifactAnnotations({ open_ref: open.open_ref, content: text, client_msg_id: item.clientMessage.id,
        gateway_annotations: metadata, ...(blocks.length ? { content_blocks: [{ type: 'text', text }, ...blocks] } : {}) });
    } catch (error) {
      const code = error.data?.code || error.data?.error;
      if (['artifact_annotation_approval_required', 'artifact_annotation_permission_required'].includes(code)) void loadAccess();
      throw error;
    }
    stop();
    setNotice('');
    setConversationOpen(true);
    if (conversationOpen) void loadConversation();
  }

  return <section className="cc-apps-page cc-apps-viewer-page" aria-label="应用预览" data-standalone-review={dedicated || undefined}>
    <div className="cc-apps-viewer-header cc-app-review-toolbar">
      <button type="button" className="cc-apps-back-button" onClick={onBack} aria-label="返回应用列表"><ArrowLeft size={17} aria-hidden="true" /><span>返回应用</span></button>
      <div className="cc-apps-viewer-title" title={title}>{title}</div>
      <div className="cc-app-review-actions">
        {access === 'owner' && <button type="button" className="oc-btn oc-btn-default" onClick={() => setManageOpen(true)}>批注权限</button>}
        {approved && <>
          <button type="button" className="oc-btn oc-btn-default" aria-pressed={conversationOpen} onClick={() => setConversationOpen(value => !value)}><MessageSquare size={15} aria-hidden="true" />批注会话</button>
          <button type="button" className="oc-btn oc-btn-primary" aria-pressed={mode} disabled={connecting || !url} onClick={start}><Pencil size={15} aria-hidden="true" />{connecting ? '正在连接…' : mode ? '退出批注' : '批注应用'}</button>
        </>}
        {access === 'none' && <button type="button" className="oc-btn oc-btn-default" onClick={() => setRequestOpen(true)}>申请批注</button>}
        {access === 'pending' && <><span role="status">待审批</span><button type="button" className="oc-btn oc-btn-default" onClick={() => loadAccess()}>检查审批结果</button></>}
        {deniedStates[access] && <span role="status">{deniedStates[access]}</span>}
        {access === 'error' && <button type="button" className="oc-btn oc-btn-default" onClick={() => loadAccess()}>重试读取批注权限</button>}
        {onOpenWindow && <button type="button" className="cc-apps-viewer-external" onClick={onOpenWindow} title="新页面打开"><ExternalLink size={16} aria-hidden="true" /><span>新页面打开</span></button>}
      </div>
    </div>
    {notice && <p className="cc-app-review-notice" role="status">{notice}</p>}
    {!url && previewFailed && <div className="cc-app-review-notice" role="status">暂时无法打开应用。{' '}
      <button type="button" className="oc-btn oc-btn-default" onClick={() => {
        setPreviewFailed(false);
        setPreviewAttempt(attempt => attempt + 1);
      }}>重试打开</button>
    </div>}
    {!url && !previewFailed && <p className="cc-app-review-notice" role="status">正在打开应用…</p>}
    {dedicated && url && access === 'unavailable' && <p className="cc-app-review-notice" role="status">这个应用的批注申请暂时不可用。</p>}
    <div className={conversationOpen ? 'cc-app-review-body has-conversation' : 'cc-app-review-body'}>
      {url && <iframe ref={iframe} onLoad={setupFrame} className="cc-apps-viewer-frame" src={url} title={title}
        sandbox="allow-scripts allow-forms allow-same-origin allow-popups allow-modals allow-downloads" referrerPolicy="no-referrer" />}
      {approved && conversationOpen && <aside className="cc-app-review-conversation" aria-label="应用批注会话">
        <header><strong>批注会话</strong><button type="button" className="cc-app-editor-close" aria-label="关闭批注会话" onClick={() => setConversationOpen(false)}><X size={17} /></button></header>
        {messageError ? <button type="button" className="oc-btn oc-btn-default" onClick={() => loadConversation()}>重试读取会话</button>
          : !messages ? <p role="status">正在读取…</p> : !messages.length ? <p>发出的批注和助手的回复会显示在这里。</p>
            : <ol aria-live="polite">{messages.map(message => <li key={message.id}><strong>{message.from_agent ? '助手' : '你'}</strong><p>{typeof message.content === 'string' ? message.content : ''}</p></li>)}</ol>}
      </aside>}
    </div>
    {requestOpen && <RequestAnnotation title={title} onClose={() => setRequestOpen(false)} onSubmit={async note => {
      try {
        const result = await api.changeArtifactAnnotationAccess(id, { action: 'request', note });
        setAccess(result.status);
      } catch (error) {
        if (error.status !== 409 || !await loadAccess()) throw error;
      }
      setRequestOpen(false);
    }} />}
    {manageOpen && <ArtifactAnnotationPermissions app={{ id, title }} onClose={() => setManageOpen(false)} />}
    {capture && <GatewayAnnotationPopover capture={capture} onCancel={stop} onSubmit={send} onScreenshot={screenshot}
      destinationLabel="应用批注会话" />}
    {footer}
  </section>;
}
