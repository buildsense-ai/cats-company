import React, { useEffect, useRef, useState } from 'react';
import { ArrowUp, X } from 'lucide-react';
import { api, getAuthRevision, getToken, isCurrentAuthSession } from '../api';
import { createAgentTaskTopicRecord } from '../utils/agent-task-topic';
import { parseWorkbenchEdit, workbenchEditPrompt } from './personal-workbench-edit';

const pause = signal => new Promise(resolve => {
  if (signal.aborted) { resolve(); return; }
  const finish = () => {
    clearTimeout(timer);
    signal.removeEventListener('abort', finish);
    resolve();
  };
  const timer = setTimeout(finish, 1200);
  signal.addEventListener('abort', finish, { once: true });
});

const messageId = message => Number(message?.id || message?.seq_id || 0);
function assistantText(message) {
  const blocks = message.content_blocks?.filter(block => block.type === 'text').map(block => block.text || '').join('\n');
  return (blocks || (typeof message.content === 'string' ? message.content : '')).trim();
}

export default function PersonalWorkbenchChat({
  agent, app, items, annotations, onClearAnnotations, onRemoveAnnotation, onPreview, onApply, onClose, onManual, onAddAssistant,
}) {
  const [input, setInput] = useState('');
  const [turns, setTurns] = useState([]);
  const [proposal, setProposal] = useState(null);
  const [previewing, setPreviewing] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [awaited, setAwaited] = useState(null);
  const inputRef = useRef(null);
  const request = useRef(null);
  const topic = useRef(null);
  const outgoing = useRef(null);
  const stale = Boolean(proposal && proposal.revision !== app.revision);

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (annotations.length) inputRef.current?.focus({ preventScroll: !window.matchMedia('(max-width: 870px)').matches });
  }, [annotations.length]);
  useEffect(() => {
    if (stale && previewing) {
      setPreviewing(false);
      onPreview(null);
    }
  }, [stale, previewing, onPreview]);

  async function waitForReply(turn, signal) {
    const deadline = Date.now() + 90000;
    const uid = String(agent.uid || agent.id);
    while (!signal.aborted && Date.now() < deadline) {
      const result = await api.getMessages(topic.current.topicId, 30, 0, true, 0, { signal, timeoutMs: 10000 });
      const reply = (result.messages || []).filter(message => messageId(message) > turn.after
        && String(message.from_uid || '').replace(/^usr/, '') === uid && assistantText(message))
        .sort((a, b) => messageId(b) - messageId(a))[0];
      if (reply) return assistantText(reply);
      await pause(signal);
    }
    throw Error('助手还在处理。你可以继续等待。');
  }

  async function receive(turn, signal) {
    setBusy('正在等助手回复…');
    const text = await waitForReply(turn, signal);
    if (signal.aborted || !isCurrentAuthSession(turn.token, turn.auth)) return;
    const result = parseWorkbenchEdit(text, turn.base, turn.items);
    setTurns(previous => [...previous, { role: 'assistant', text: result.reply || (result.proposal ? '我整理了以下修改。' : text) }]);
    if (result.invalid) setError('这份修改包含工作台无法应用的内容。可以请助手再给一份。');
    if (result.proposal) setProposal({ ...result.proposal, revision: turn.revision });
    setAwaited(null);
  }

  async function start(continueWaiting = false) {
    const comment = input.trim();
    const notes = annotations.map(note => `批注位置：${note.label}\n批注：${note.body}`);
    const description = [...notes, comment].filter(Boolean).join('\n\n');
    if (request.current || !agent || (!continueWaiting && (!description || awaited))) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setError('');
    try {
      if (continueWaiting) {
        await receive(awaited, signal);
        return;
      }
      const turn = { base: app.definition, revision: app.revision, items, token: getToken(), auth: getAuthRevision() };
      setBusy('正在发送…');
      if (!topic.current) {
        topic.current = await createAgentTaskTopicRecord({ agent, taskName: '编辑个人工作台' });
        if (!signal.aborted && isCurrentAuthSession(turn.token, turn.auth)) window.dispatchEvent(new Event('cc:data-changed'));
      }
      if (signal.aborted || !isCurrentAuthSession(turn.token, turn.auth)) return;
      const requestText = [description, ...annotations.filter(note => note.targetId)
        .map(note => `批注目标「${note.label}」的条目 ID：${note.targetId}`)].join('\n');
      const content = workbenchEditPrompt(turn.base, turn.items, requestText);
      if (outgoing.current?.content !== content) outgoing.current = { content, client_msg_id: crypto.randomUUID() };
      const sent = await api.sendMessage(topic.current.topicId, outgoing.current);
      if (signal.aborted || !isCurrentAuthSession(turn.token, turn.auth)) return;
      turn.after = messageId(sent.message) || messageId(sent);
      if (!turn.after) throw Error('暂时无法确认消息已发送。');
      outgoing.current = null;
      setInput('');
      onClearAnnotations(annotations.map(note => note.key));
      setTurns(previous => [...previous, { role: 'user', text: description }]);
      setAwaited(turn);
      setProposal(null);
      setPreviewing(false);
      onPreview(null);
      await receive(turn, signal);
    } catch (failure) {
      if (!signal.aborted) setError(failure.message || '暂时无法完成，请稍后重试。');
    } finally {
      if (request.current === controller) {
        request.current = null;
        if (!signal.aborted) setBusy('');
      }
    }
  }

  async function apply() {
    if (request.current || busy || !proposal || proposal.revision !== app.revision) return;
    setBusy('正在应用…');
    setError('');
    try {
      await onApply(proposal.definition, proposal.revision);
      setProposal(null);
      setPreviewing(false);
      onPreview(null);
    } catch (failure) {
      setError(failure.status === 409 ? '工作台已有新版本，请按当前内容重新提出修改。' : '暂时无法应用修改，可以重试。');
    } finally {
      setBusy('');
    }
  }

  return <aside className="cc-personal-panel cc-workbench-chat" aria-label="用助手编辑工作台">
    <div className="cc-personal-panel-head">
      <h2>{agent ? `和${agent.display_name || agent.username || '助手'}一起编辑` : '用助手编辑'}</h2>
      <button type="button" className="cc-personal-icon-btn" title="退出编辑" aria-label="退出编辑" disabled={busy === '正在应用…'} onClick={onClose}>
        <X size={18} aria-hidden="true" />
      </button>
    </div>
    {agent ? <>
      {turns.length === 0 ? <p>告诉助手想怎么改，也可以在页面上标个位置。</p> : <ol className="cc-workbench-chat-turns" aria-label="编辑对话" aria-live="polite">
        {turns.map((turn, index) => <li key={index} className={`is-${turn.role}`}>{turn.text}</li>)}
      </ol>}
      {proposal && <section className="cc-workbench-proposal" aria-label="修改建议">
        <strong>修改建议</strong>
        <dl>{proposal.changes.map(change => <div key={change.field}>
          <dt>{change.label}</dt><dd><span>{change.before}</span><span aria-hidden="true"> → </span><strong>{change.after}</strong></dd>
        </div>)}</dl>
        {stale ? <p role="status">工作台已更新。请按当前版本重新提出修改。</p> : <div className="cc-personal-actions">
          <button type="button" className="oc-btn oc-btn-default" disabled={!!busy}
            onClick={() => { onPreview(previewing ? null : proposal.definition); setPreviewing(!previewing); }}>
            {previewing ? '退出预览' : '预览修改'}
          </button>
          <button type="button" className="oc-btn oc-btn-primary" disabled={!!busy} onClick={apply}>应用修改</button>
        </div>}
      </section>}
      {annotations.map(note => <div key={note.key} className="cc-workbench-draft-note">
        <div><strong>{note.label}</strong><p>{note.body}</p></div>
        <button type="button" className="cc-personal-icon-btn" aria-label={`移除批注 ${note.label}`}
          onClick={() => onRemoveAnnotation(note.key)} disabled={!!busy}><X size={15} /></button>
      </div>)}
      <form className="cc-workbench-chat-compose" onSubmit={event => { event.preventDefault(); void start(); }}>
        <textarea ref={inputRef} aria-label="告诉助手怎么改" placeholder="例如，把工作台改成列表，文件放在图片前面"
          value={input} maxLength={2000} rows={3} onChange={event => setInput(event.target.value)} disabled={!!busy || !!awaited}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
              event.preventDefault();
              void start();
            }
          }} />
        <div className="cc-personal-actions">
          <button type="submit" className="oc-btn oc-btn-primary" disabled={!!busy || !!awaited || (!input.trim() && !annotations.length)}>
            <ArrowUp size={15} aria-hidden="true" />发送
          </button>
        </div>
      </form>
      {busy && <p role="status">{busy}</p>}
      {error && <p role="alert">{error}</p>}
      {awaited && !busy && <button type="button" className="oc-btn oc-btn-default" onClick={() => start(true)}>继续等待</button>}
    </> : <>
      <p>添加自己的助手后，就可以用聊天和批注编辑工作台。</p>
      <button type="button" className="oc-btn oc-btn-default" onClick={onAddAssistant}>添加助手</button>
    </>}
    <button type="button" className="cc-personal-export-action" disabled={!!busy} onClick={onManual}>手动编辑</button>
  </aside>;
}
