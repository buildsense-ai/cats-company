import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ExternalLink, Pencil, X } from 'lucide-react';
import { RefreshCw } from '../widgets/desktop-icons';
import { api, getAuthRevision, resolveMediaURL } from '../api';
import {
  artifactOpenBindingUsable, createGatewayAnnotationHost, GATEWAY_ANNOTATIONS_CONTRACT,
  normalizeArtifactOpenBinding, normalizeGatewayAnnotations,
} from '../gateway-annotations';
import useDialogBehavior from '../utils/use-dialog-behavior';
import { sendApplicationAnnotationBatch } from '../utils/application-annotation-batch';
import { GatewayAnnotationPopover } from '../widgets/cloud-artifacts-panel';
import ArtifactAnnotationPermissions from '../widgets/artifact-annotation-permissions';
import ArtifactReviewDock from '../widgets/artifact-review-dock';
import AnnotationDraftCards from '../widgets/annotation-draft-cards';
import { applicationAnnotationArrival } from '../utils/annotation-arrival';
import ChatComposer from '../widgets/chat-composer';
import { renderSafeMarkdown } from '../widgets/markdown-utils';
import { useFeedback } from '../components/feedback-system';

function RequestAnnotation({ title, onSubmit, onClose, busy, note, setNote, error }) {
  const target = useRef(null);
  const close = onClose;
  useDialogBehavior(target, { onClose: close, initialFocus: 'heading' });
  return createPortal(<div className="cc-app-editor-backdrop" onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <section className="cc-app-editor" ref={target} role="dialog" aria-modal="true" aria-labelledby="cc-app-annotation-request">
      <header><h2 id="cc-app-annotation-request" className="cc-dialog-reading-focus" tabIndex={-1}>申请批注 · {title}</h2>
        <button type="button" className="cc-app-editor-close" aria-label="关闭申请" onClick={close}><X size={18} /></button>
      </header>
      <p className="cc-app-editor-hint">应用所有者通过后，你就能在这个应用里提交批注。</p>
      <form onSubmit={async event => {
        event.preventDefault();
        if (!busy) await onSubmit(note.trim());
      }}>
        <label>申请说明（选填）<textarea rows={3} maxLength={500} disabled={busy} value={note} onChange={event => setNote(event.target.value)} /></label>
        {error && <p className="cc-app-editor-error" role="alert">{error}</p>}
        <footer><button type="button" onClick={close}>{busy ? '关闭' : '取消'}</button>
          <button type="submit" disabled={busy}>{busy ? '正在提交…' : '提交申请'}</button>
        </footer>
      </form>
    </section>
  </div>, document.body);
}

const deniedStates = { denied: '申请未通过', revoked: '批注授权已撤销' };
const selectionHint = '点击元素或拖框选择，Esc 退出';
const canReview = state => state === 'owner' || state === 'approved';
const gatewayPlatformByOrigin = {
  'https://artifact.catsco.cc': 'https://app.catsco.cc',
  'https://artifact.catsco.cn': 'https://app.catsco.cn',
};

function annotationUnavailableNotice(origin, appId) {
  const platform = gatewayPlatformByOrigin[origin];
  if (platform && ['127.0.0.1', 'localhost', '[::1]'].includes(window.location.hostname)) {
    const url = new URL(platform);
    url.searchParams.set('app_review', appId);
    return { text: '线上应用暂时无法连接本地前端的批注功能。', officialURL: url.href };
  }
  return { text: '应用的批注功能未响应，请重试。' };
}

function ReviewMessage({ message }) {
  const content = message.content;
  const blocks = message.content_blocks || [];
  const text = blocks.filter(block => ['text', 'assistant_text'].includes(block.type))
    .map(block => block.text || block.payload?.text).filter(Boolean).join('\n\n')
    || (typeof content === 'string' ? content : content?.text || content?.payload?.text || '');
  const rich = typeof content === 'object' && content ? [...blocks, { type: message.msg_type, ...content }] : blocks;
  const comments = Array.isArray(message.annotation_comments) ? message.annotation_comments : [];
  const attachments = new Map();
  for (const block of rich) {
    if (!['file', 'image', 'voice', 'video', 'link'].includes(block.type)) continue;
    const { url, name, filename, title } = block.payload || block;
    if (typeof url !== 'string' || !/^(https?:\/\/|\/(?![\\/]))/i.test(url)) continue;
    const { annotation_index: number, screenshot_role: role } = block.payload || {};
    const selection = block.type === 'image' && Number.isInteger(number) && number > 0 && number <= comments.length
      && ['full', 'crop'].includes(role) ? number : null;
    attachments.set(url, {
      name: selection ? (role === 'crop' ? '选区截图' : '完整截图') : name || filename || title || (block.type === 'image' ? '查看图片' : '打开附件'),
      url: resolveMediaURL(url), selection,
    });
  }
  if (!text && !attachments.size && !comments.length) return null;
  const renderFiles = selection => {
    const files = [...attachments.values()].filter(file => file.selection === selection);
    return files.length ? <ul className="cc-app-review-attachments">{files.map(file =>
      <li key={file.url}><a href={file.url} target="_blank" rel="noopener noreferrer">{file.name}</a></li>)}</ul> : null;
  };
  return <li>
    <strong>{message.from_agent ? '助手' : '你'}</strong>
    {text && <div className="cc-app-review-message" dangerouslySetInnerHTML={{ __html: renderSafeMarkdown(text) }} />}
    {comments.length > 0 && <ol>{comments.map((comment, index) => (
      <li key={index}><p>{index + 1}. {comment}</p>{renderFiles(index + 1)}</li>
    ))}</ol>}
    {renderFiles(null)}
  </li>;
}

export default function ArtifactReviewViewer({ app, reviewDrafts, onBack, onOpenWindow, footer, dedicated = false, backLabel }) {
  const id = app.id;
  const feedback = useFeedback();
  const [session] = useState(() => reviewDrafts?.get(id) || { drafts: [], input: '', comment: '', pending: 0 });
  const [title, setTitle] = useState(app.title || id);
  const [url, setURL] = useState(app.viewerURL || '');
  const [frameVersion, setFrameVersion] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [access, setAccess] = useState('');
  const [requestOpen, setRequestOpen] = useState(false);
  const [requestNote, setRequestNote] = useState('');
  const [requestBusy, setRequestBusy] = useState(false);
  const [requestError, setRequestError] = useState('');
  const requestLock = useRef(false);
  const accessRead = useRef(0);
  const [manageOpen, setManageOpen] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [mode, setMode] = useState(false);
  const [capture, setCapture] = useState(null);
  const [drafts, setDraftRows] = useState(session.drafts);
  const [input, setInputValue] = useState(session.input);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [notice, setNotice] = useState(null);
  const [dockMinimized, setDockMinimized] = useState(false);
  const [conversationOpen, setConversationOpen] = useState(false);
  const [messages, setMessages] = useState(null);
  const [messageError, setMessageError] = useState(false);
  const [pendingReply, setPendingReply] = useState(session.pending);
  const [seenReply, setSeenReply] = useState(session.seen);
  const iframe = useRef(null);
  const host = useRef(null);
  const binding = useRef(null);
  const captureRef = useRef(null);
  const inputRef = useRef(null);
  const sendLock = useRef(false);
  const wantsMode = useRef(false);
  const active = useRef(false);
  const connectingRef = useRef(false);
  const timers = useRef([]);
  const conversationRead = useRef(null);
  const [progress, setProgress] = useState('');
  const accessRef = useRef('');
  const launchSeq = useRef(0);
  const authority = useRef(getAuthRevision()).current;

  useEffect(() => {
    if (app.title) setTitle(current => (current === id ? app.title : current));
  }, [app.title, id]);

  const setDrafts = useCallback(update => {
    session.drafts = update(session.drafts);
    setDraftRows(session.drafts);
  }, [session]);
  const setInput = useCallback(value => {
    session.input = value;
    setInputValue(value);
  }, [session]);

  useEffect(() => { reviewDrafts?.set(id, session); }, [id, reviewDrafts, session]);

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
  useEffect(() => {
    if (!mode) return undefined;
    const exitSelection = event => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229
        || event.target.closest?.('[role="dialog"], [role="alertdialog"]')) return;
      event.preventDefault();
      stop();
    };
    window.addEventListener('keydown', exitSelection);
    return () => window.removeEventListener('keydown', exitSelection);
  }, [mode, stop]);
  const retire = useCallback(() => {
    const open = binding.current?.openBinding;
    binding.current = null;
    if (open) void api.revokeArtifactOpenBinding(open.open_ref).catch(() => {});
    host.current?.deactivate();
    clearTimers();
  }, [clearTimers]);

  const loadAccess = useCallback(async ({ signal, quiet } = {}) => {
    if (requestLock.current) return null;
    const read = ++accessRead.current;
    const current = () => active.current && !signal?.aborted && getAuthRevision() === authority && read === accessRead.current;
    try {
      const result = await api.getArtifactReviewAccess(id, { signal, timeoutMs: 10000 });
      if (current()) {
        accessRef.current = result.status;
        setAccess(result.status);
        if (result.app?.title) setTitle(result.app.title);
      }
      return result;
    } catch (error) {
      if (current() && (!quiet || [401, 403, 404].includes(error.status))) {
        const status = [401, 403, 404].includes(error.status) ? 'unavailable' : 'error';
        accessRef.current = status;
        setAccess(status);
      }
      return null;
    }
  }, [id, authority]);

  async function requestAccess(note) {
    if (requestLock.current || getAuthRevision() !== authority) return;
    requestLock.current = true;
    ++accessRead.current;
    setRequestBusy(true);
    setRequestError('');
    try {
      const result = await api.changeArtifactAnnotationAccess(id, { action: 'request', note });
      if (!active.current || getAuthRevision() !== authority) return;
      accessRef.current = result.status;
      setAccess(result.status);
      setRequestOpen(false);
      setRequestNote('');
    } catch {
      requestLock.current = false;
      const result = await loadAccess();
      if (result && result.status !== 'none') setRequestOpen(false);
      else setRequestError('申请结果未确认，请核对批注权限后重试。');
    } finally {
      requestLock.current = false;
      setRequestBusy(false);
    }
  }

  useEffect(() => {
    active.current = true;
    const controller = new AbortController();
    const bridge = createGatewayAnnotationHost({
      getBinding: () => getAuthRevision() === authority && canReview(accessRef.current)
        && artifactOpenBindingUsable(binding.current?.openBinding) ? binding.current : null,
      onReady: () => {
        clearTimers();
        connectingRef.current = false;
        setConnecting(false);
        if (wantsMode.current && bridge.setMode('select')) {
          setMode(true);
          setNotice(null);
        }
      },
      onSelection: (selection, page) => {
        const previous = captureRef.current;
        const next = { ...selection, frame: iframe.current, page, document: bridge.sessionToken,
          openRef: binding.current?.openBinding.open_ref, body: previous?.body || session.comment };
        captureRef.current = next;
        setDockMinimized(false);
        setCapture(next);
      },
      onModeChange: value => {
        if (value === 'off') {
          wantsMode.current = false;
          captureRef.current = null;
          setCapture(null);
          setMode(false);
          setNotice(null);
        }
      },
      onPageChange: () => {
        if (captureRef.current && !captureRef.current.draftId) {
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
  }, [authority, loadAccess, retire, clearTimers, session]);
  useEffect(() => {
    if (app.viewerURL) return undefined;
    let cancelled = false;
    const seq = ++launchSeq.current;
    async function openPreview() {
      try {
        const result = await api.requestArtifactLaunch({ app: id });
        if (!result?.launch_url) throw new Error('missing launch URL');
        if (cancelled || seq !== launchSeq.current) {
          if (result?.open_binding?.open_ref) void api.revokeArtifactOpenBinding(result.open_binding.open_ref).catch(() => {});
          return;
        }
        setURL(result.launch_url);
      } catch {
        if (!cancelled && seq === launchSeq.current) setPreviewFailed(true);
      }
    }
    void openPreview();
    return () => { cancelled = true; };
  }, [app.viewerURL, id, previewAttempt]);

  async function refreshApp() {
    if (refreshing || connectingRef.current || connecting || sendLock.current || sending || (!url && !previewFailed)) return;
    if (!url) {
      setPreviewFailed(false);
      setPreviewAttempt(attempt => attempt + 1);
      return;
    }
    const seq = ++launchSeq.current;
    wantsMode.current = false;
    if (captureRef.current?.draftId) delete session.edits?.[captureRef.current.draftId];
    if (mode || captureRef.current) stop();
    connectingRef.current = false;
    setConnecting(false);
    retire();
    setNotice(null);
    setRefreshing(true);
    try {
      const result = await api.requestArtifactLaunch({ app: id });
      if (!result?.launch_url) throw new Error('missing launch URL');
      if (!active.current || getAuthRevision() !== authority || seq !== launchSeq.current) {
        if (result?.open_binding?.open_ref) void api.revokeArtifactOpenBinding(result.open_binding.open_ref).catch(() => {});
        return;
      }
      setPreviewFailed(false);
      setURL(result.launch_url);
      setFrameVersion(version => version + 1);
    } catch {
      if (active.current && getAuthRevision() === authority && seq === launchSeq.current) {
        setNotice({ text: '暂时无法刷新应用，请重试。' });
      }
    } finally {
      if (active.current && seq === launchSeq.current) setRefreshing(false);
    }
  }

  const approved = canReview(access);
  useEffect(() => {
    if (approved || !access || access === 'error') return;
    if (binding.current) { retire(); stop(); setConnecting(false); connectingRef.current = false; }
    setConversationOpen(false);
    setDockMinimized(false);
    setMessages(null);
    if (captureRef.current) stop();
    setDrafts(() => []);
    setInput('');
    session.comment = '';
    session.edits = undefined;
    session.pending = 0;
    setProgress('');
    session.seen = undefined;
    setPendingReply(0);
    setSeenReply(undefined);
    setSendError('');
  }, [access, approved, retire, stop, session, setDrafts, setInput]);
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
    const pending = conversationRead.current;
    if (pending && !pending.signal?.aborted) return pending.promise;
    const read = { signal };
    conversationRead.current = read;
    const current = () => !signal?.aborted && active.current && canReview(accessRef.current)
      && read === conversationRead.current && getAuthRevision() === authority;
    read.promise = (async () => {
    try {
      const result = await api.getArtifactAnnotationConversation(id, { signal, timeoutMs: 10000 });
      if (!current()) return;
      const history = result.messages || [];
      const latestReply = Number(history.findLast(message => message.from_agent)?.id) || 0;
      if (session.seen === undefined) {
        session.seen = session.pending ? Math.min(latestReply, session.pending - 1) : latestReply;
        setSeenReply(session.seen);
      }
      if (session.pending && latestReply > session.pending) {
        session.pending = 0;
        setPendingReply(0);
      }
      setMessages(history);
      setMessageError(false);
    } catch (error) {
      if (!current()) return;
      if (error.status === 403) {
        setMessages(null);
        void loadAccess();
      } else setMessageError(true);
    } finally {
      if (conversationRead.current === read) conversationRead.current = null;
    }
    })();
    return read.promise;
  }, [id, authority, session, loadAccess]);
  const latestReply = Number(messages?.findLast(message => message.from_agent)?.id) || 0;
  useEffect(() => {
    if (!conversationOpen || latestReply <= (session.seen || 0)) return;
    session.seen = latestReply;
    setSeenReply(latestReply);
  }, [conversationOpen, latestReply, session]);
  useEffect(() => {
    if (!approved) return;
    const controller = new AbortController();
    let timer;
    const refresh = async () => {
      window.clearTimeout(timer);
      if (!document.hidden) await loadConversation(controller.signal);
      window.clearTimeout(timer);
      if (!controller.signal.aborted && (conversationOpen || pendingReply)) {
        timer = window.setTimeout(refresh, 6000);
      }
    };
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      controller.abort();
      window.removeEventListener('focus', refresh);
      window.clearTimeout(timer);
    };
  }, [approved, conversationOpen, Boolean(pendingReply), loadConversation]);

  async function getOpenBinding() {
    if (!active.current || getAuthRevision() !== authority || !canReview(accessRef.current)) {
      throw Error('批注权限已变化，请重新打开应用。');
    }
    const existing = binding.current?.openBinding;
    if (artifactOpenBindingUsable(existing)) return existing;
    retire();
    const result = await api.requestArtifactLaunch({ app: id, annotation_review: true });
    const open = normalizeArtifactOpenBinding(result.open_binding);
    if (!active.current || getAuthRevision() !== authority || !canReview(accessRef.current)
      || !open || open.app_id !== id || !artifactOpenBindingUsable(open)
      || new URL(url, window.location.href).origin !== open.app_origin) {
      if (open) void api.revokeArtifactOpenBinding(open.open_ref).catch(() => {});
      throw Error('暂时无法连接批注，请重新打开应用后重试。');
    }
    // The iframe already authenticated when the app opened. Bind the bridge
    // to that window so entering review does not navigate the current app.
    binding.current = { openBinding: open, appId: id, agentUid: open.agent_uid, url: open.app_origin, frame: iframe.current };
    return open;
  }

  async function start() {
    if (mode) { stop(); setNotice(null); return; }
    if (refreshing || connectingRef.current || sendLock.current || captureRef.current || !approved) return;
    if (artifactOpenBindingUsable(binding.current?.openBinding) && host.current?.readyCapabilities().length) {
      wantsMode.current = true;
      if (host.current.setMode('select')) { setMode(true); setNotice(null); }
      return;
    }
    wantsMode.current = true;
    connectingRef.current = true;
    setConnecting(true);
    setNotice(null);
    try {
      const open = await getOpenBinding();
      timers.current = [window.setTimeout(() => {
        if (!connectingRef.current) return;
        wantsMode.current = false;
        host.current?.deactivate();
        connectingRef.current = false;
        setConnecting(false);
        setNotice(annotationUnavailableNotice(open.app_origin, id));
      }, 5000)];
      setupFrame();
    } catch (error) {
      if (!active.current) return;
      wantsMode.current = false;
      connectingRef.current = false;
      setConnecting(false);
      if (error.status === 403) {
        setNotice({ text: '未能验证这次批注的权限，请重试。' });
        void loadAccess();
      } else setNotice({ text: '暂时无法连接批注，请重试。' });
    }
  }

  function setupFrame() {
    if (!binding.current) return;
    if (captureRef.current && !captureRef.current.draftId) {
      captureRef.current = { ...captureRef.current, invalidated: true };
      setCapture(captureRef.current);
    }
    setMode(false);
    binding.current.frame = iframe.current;
    host.current?.connect();
    for (const after of [180, 500, 1200]) timers.current.push(window.setTimeout(() => host.current?.retransmit(), after));
  }
  function assertSelection(item) {
    const open = binding.current?.openBinding;
    const page = host.current?.page;
    if (!artifactOpenBindingUsable(open) || item.openRef !== open.open_ref || item.document !== host.current?.sessionToken
      || item.invalidated || !active.current || getAuthRevision() !== authority
      || item.page?.path !== page?.path || item.page?.revision !== page?.revision) {
      throw Error('批注位置已失效，请回到原页面，或删除后重新框选。');
    }
    return open;
  }
  const screenshot = useCallback(async (item, signal) => {
    if (captureRef.current !== item || item.document !== host.current?.sessionToken) throw Error('请重新选择批注位置。');
    const result = await host.current.captureScreenshot({ selectionId: item.id, page: item.page, signal });
    return { screenshots: result.screenshots, warnings: result.warnings };
  }, []);

  function assertDraftDestination(item, open) {
    // Saved selections are evidence, not authority. This binding is issued for
    // the current account and must still route to the original app review.
    if (!active.current || getAuthRevision() !== authority || !canReview(accessRef.current)
      || binding.current?.openBinding !== open || !artifactOpenBindingUsable(open)) {
      throw Error('批注连接已失效，请重试发送。');
    }
    if (item.agentUid !== open.agent_uid || item.topicId !== open.topic_id || item.origin !== open.app_origin) {
      throw Error('应用的批注会话已变更，请重新框选后发送。');
    }
  }

  async function sendBatch(open, extra) {
    const entries = drafts.map(draft => {
      const { selection, body, capture } = draft;
      const metadata = normalizeGatewayAnnotations({
        contract_version: GATEWAY_ANNOTATIONS_CONTRACT, app_id: id, agent_uid: open.agent_uid, page: selection.page,
        annotations: [{ id: selection.id, kind: selection.kind, label: selection.label || '', body, target: selection.target }],
      });
      if (!metadata) throw Error('批注内容超出限制，请缩短后重试。');
      if (!selection.receipts || selection.receipts.capture !== capture) {
        selection.receipts = { capture, images: new Map() };
      }
      return { selection, body, capture, metadata, receipts: selection.receipts };
    });
    try {
      return await sendApplicationAnnotationBatch({
        open, entries, extra, assertCurrent: entry => assertDraftDestination(entry.selection, open),
        onProgress: setProgress,
      });
    } catch (error) {
      const code = error.data?.code || error.data?.error;
      if (['artifact_annotation_approval_required', 'artifact_annotation_permission_required'].includes(code)) void loadAccess();
      if (code === 'artifact_screenshots_invalid') throw Error('服务未接受截图。请编辑批注，选择仅发送评论和定位后重试。');
      if (code === 'artifact_open_binding_invalid') {
        retire();
        throw Error('批注连接已失效，请重试发送。');
      }
      throw error;
    }
  }

  function focusComposer() {
    setDockMinimized(false);
    requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
  }

  function stageDraft(item, body, screenshots) {
    if (item !== captureRef.current || item.invalidated) throw Error('批注位置已变化，请重新框选。');
    if (!item.draftId && drafts.length >= 20) throw Error('一次最多添加 20 条批注，请先发送或删除部分批注。');
    if (item.draftId) {
      setDrafts(current => current.map(draft => draft.id === item.draftId ? { ...draft, body, capture: screenshots,
        thumbnail: screenshots?.screenshots.find(image => image.role === 'crop')?.data_url } : draft));
      delete session.edits?.[item.draftId];
    } else {
      const open = assertSelection(item);
      const { id, kind, label, target, page } = item;
      const selection = { id, kind, label, target, page, agentUid: open.agent_uid, topicId: open.topic_id, origin: open.app_origin };
      const arrival = applicationAnnotationArrival(item);
      setDrafts(current => [...current, { id, selection, body, capture: screenshots, arrival,
        number: (current.at(-1)?.number || 0) + 1,
        thumbnail: screenshots?.screenshots.find(image => image.role === 'crop')?.data_url }]);
      session.comment = '';
    }
    stop();
    setSendError('');
    focusComposer();
  }

  function cancelEditor() {
    const draftId = captureRef.current?.draftId;
    if (draftId) delete session.edits?.[draftId];
    else session.comment = '';
    captureRef.current = null;
    setCapture(null);
    if (mode) host.current?.setMode('select');
  }

  function editDraft(draftId) {
    if (sendLock.current || captureRef.current) return;
    const draft = drafts.find(item => item.id === draftId);
    if (!draft) return;
    if (mode) stop();
    const item = { ...draft.selection, frame: iframe.current, draftId, body: session.edits?.[draftId] ?? draft.body };
    captureRef.current = item;
    setCapture(item);
  }

  function removeDraft(draftId) {
    if (sendLock.current) return;
    if (captureRef.current?.draftId === draftId) cancelEditor();
    delete session.edits?.[draftId];
    setDrafts(current => current.filter(draft => draft.id !== draftId));
    setSendError('');
  }

  async function sendDrafts() {
    if (!approved || sendLock.current || captureRef.current || !drafts.length) return;
    sendLock.current = true;
    setSending(true);
    setSendError('');
    if (mode) stop();
    const extra = input.trim();
    try {
      const open = await getOpenBinding();
      const result = await sendBatch(open, extra);
      if (!active.current) return;
      session.pending = Number(result.id || result.seq_id) || session.pending;
      setPendingReply(session.pending);
      for (const draft of drafts) delete session.edits?.[draft.id];
      setDrafts(() => []);
      if (extra) setInput('');
      feedback.notify({ tone: 'success', message: '已发送批注' });
    } catch (failure) {
      if (active.current) setSendError(failure.message || '批注发送失败，请重试。');
    } finally {
      sendLock.current = false;
      if (active.current) {
        setSending(false);
        setProgress('');
        if (session.pending || conversationOpen) void loadConversation();
      }
    }
  }

  const editingDraft = drafts.find(draft => draft.id === capture?.draftId);
  const replyStatus = latestReply > (seenReply ?? latestReply)
    ? '有新回复' : pendingReply > latestReply ? '等待助手回复' : '';

  return <section className="cc-apps-page cc-apps-viewer-page" aria-label="应用预览" data-standalone-review={dedicated || undefined}>
    <div className="cc-apps-viewer-header cc-app-review-toolbar">
      <button type="button" className="cc-apps-back-button" onClick={onBack} aria-label={backLabel || '返回应用列表'}><ArrowLeft size={17} aria-hidden="true" /><span>{backLabel || '返回应用'}</span></button>
      <div className="cc-apps-viewer-title" title={title}>{title}</div>
      <div className="cc-app-review-actions">
        {access === 'owner' && <button type="button" className="oc-btn oc-btn-default" onClick={() => setManageOpen(true)}>批注权限</button>}
        {approved && (
          <button type="button" className={`file-annotation-mode${mode ? ' is-active' : ''}`}
            aria-label="批注应用" aria-pressed={mode} aria-busy={connecting} disabled={refreshing || connecting || sending || Boolean(editingDraft) || !url}
            title={mode ? '退出批注（Esc）' : selectionHint} onClick={start}>
            <Pencil size={16} aria-hidden="true" /><span>{connecting ? '正在连接…' : mode ? '退出批注' : '批注'}</span>
          </button>
        )}
        {access === 'none' && <button type="button" className="oc-btn oc-btn-default" onClick={() => setRequestOpen(true)}>{requestBusy ? '申请提交中…' : '申请批注'}</button>}
        {access === 'pending' && <><span role="status">待审批</span><button type="button" className="oc-btn oc-btn-default" onClick={() => loadAccess()}>检查审批结果</button></>}
        {deniedStates[access] && <span role="status">{deniedStates[access]}</span>}
        {access === 'error' && <button type="button" className="oc-btn oc-btn-default" onClick={() => loadAccess()}>重试读取批注权限</button>}
        <button type="button" className="cc-apps-viewer-refresh" aria-label="刷新应用"
          aria-busy={refreshing || undefined} disabled={refreshing || connecting || sending || (!url && !previewFailed)}
          title={refreshing ? '正在刷新…' : '刷新应用'} onClick={() => void refreshApp()}>
          <RefreshCw size={16} aria-hidden="true" className={refreshing ? 'is-spinning' : ''} />
          <span>{refreshing ? '刷新中' : '刷新'}</span>
        </button>
        {onOpenWindow && <button type="button" className="cc-apps-viewer-external" onClick={onOpenWindow} title="新页面打开"><ExternalLink size={16} aria-hidden="true" /><span>新页面打开</span></button>}
      </div>
    </div>
    {notice && <p className="cc-app-review-notice" role="status">
      {notice.text}
      {notice.officialURL && <> <a href={notice.officialURL} target="_blank" rel="noopener noreferrer">去 CatsCo 正式站批注</a></>}
    </p>}
    {!url && previewFailed && <div className="cc-app-review-notice" role="status">暂时无法打开应用。{' '}
      <button type="button" className="oc-btn oc-btn-default" onClick={() => {
        setPreviewFailed(false);
        setPreviewAttempt(attempt => attempt + 1);
      }}>重试打开</button>
    </div>}
    {!url && !previewFailed && <p className="cc-app-review-notice" role="status">正在打开应用…</p>}
    {dedicated && url && access === 'unavailable' && <p className="cc-app-review-notice" role="status">这个应用的批注申请暂时不可用。</p>}
    <div className="cc-app-review-body" data-selecting={mode && !capture || undefined}>
      {url && <iframe key={frameVersion} ref={iframe} onLoad={setupFrame} className="cc-apps-viewer-frame" src={url} title={title}
        sandbox="allow-scripts allow-forms allow-same-origin allow-popups allow-modals allow-downloads" referrerPolicy="no-referrer" />}
      {approved && url && <ArtifactReviewDock minimized={dockMinimized}
        onMinimize={() => { setDockMinimized(true); setConversationOpen(false); }}
        onRestore={() => setDockMinimized(false)}
        historyOpen={conversationOpen} onToggleHistory={() => setConversationOpen(value => !value)}
        replyStatus={replyStatus}
        latestMessage={messages?.[messages.length - 1]?.id}
        history={<aside aria-label="应用批注记录">
          {messageError && <button type="button" className="oc-btn oc-btn-default" onClick={() => loadConversation()}>重试读取批注记录</button>}
          {!messages ? (!messageError && <p role="status">正在读取…</p>) : !messages.length ? (!messageError && <p>还没有批注</p>)
              : <ol aria-live="polite">{messages.map(message => <ReviewMessage key={message.id} message={message} />)}</ol>}
        </aside>}>
        <ChatComposer value={input} textareaRef={inputRef} placeholder={drafts.length ? '补充本次修改要求（可选）' : '先点批注，选中要修改的位置'}
          textareaProps={{ title: drafts.length ? undefined : '添加批注后就可以发送' }}
          onChange={event => setInput(event.currentTarget.value)}
          disabled={sending} sendAriaLabel="发送批注" sendPending={sending}
          showKeyboardHint={false}
          hasPendingContext={drafts.length > 0} sendDisabled={sending || !!capture || !drafts.length}
          onSend={() => void sendDrafts()} onKeyDown={event => {
            if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229
              || event.key !== 'Enter' || event.shiftKey) return;
            event.preventDefault();
            void sendDrafts();
          }}
          attachmentPickerVisible={false} voiceInputAvailable={false}
          context={(drafts.length > 0 || sendError) ? <>
            {drafts.length > 0 && <small role="status">发给此应用的助手，回复见批注记录 · {drafts.length} 条{drafts.length > 1 && '合并发送'} · {drafts.reduce((total, item) => total + (item.capture?.screenshots.length || 0), 0)} 张截图</small>}
            {sending && drafts.length > 0 && <small role="status">{progress || '正在准备批注…'}</small>}
            {sendError && <p className="v3-file-annotation-send-error" role="alert">已保留 {drafts.length} 条批注。{sendError}
              <button type="button" disabled={Boolean(capture)} onClick={() => void sendDrafts()}>重试</button>
            </p>}
            {drafts.length > 0 && <AnnotationDraftCards previewEvidence entries={drafts} sending={sending}
              editingId={capture?.draftId} hasUnsavedComment={Boolean(capture)} onEdit={editDraft} onRemove={removeDraft} />}
          </> : null} />
      </ArtifactReviewDock>}
    </div>
    {approved && capture && <GatewayAnnotationPopover key={capture.id} capture={capture} review destinationLabel="发给此应用的助手，回复见批注记录"
      draftLabel={editingDraft ? '保存批注' : '添加批注'} savedEvidence={editingDraft}
      onBodyChange={value => {
        if (editingDraft) {
          session.edits ||= Object.create(null);
          session.edits[editingDraft.id] = value;
        } else session.comment = value;
      }}
      onCancel={cancelEditor} onSubmit={stageDraft} onScreenshot={screenshot} />}
    {requestOpen && access === 'none' && <RequestAnnotation title={title} onClose={() => setRequestOpen(false)}
      busy={requestBusy} note={requestNote} setNote={setRequestNote} error={requestError} onSubmit={requestAccess} />}
    {manageOpen && <ArtifactAnnotationPermissions app={{ id, title }} onClose={() => setManageOpen(false)} />}
    {footer}
  </section>;
}
