import PwaDownloadLink from './pwa-download-link';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FolderOpen, Download, FileArchive, FileText, FileCode2, Image, Film, Music, Globe, Sheet, CornerUpLeft, X, Search } from 'lucide-react';
import { createCloudArtifactPreviewFile, findKnownArtifactsInText, messagePreviewPayload, previewFileDescriptor } from './chat-message';
import { dismissTideDialog } from '../utils/tide-dismiss';

const categories = ['全部', '文档', '媒体', '造物', '其他'];

function classify(d, type) {
  if (type === 'artifact') return ['造物', Globe];
  if (d.isImage || type === 'image') return ['媒体', Image];
  if (d.isVideo || type === 'video') return ['媒体', Film];
  if (type === 'audio' || ['mp3','wav','m4a'].includes(d.ext)) return ['媒体', Music];
  if (['zip','7z','rar','tar','gz'].includes(d.ext)) return ['其他', FileArchive];
  if (d.isSpreadsheet) return ['文档', Sheet];
  if (d.isPdf || d.isOffice || d.isMarkdown || d.ext === 'txt') return ['文档', FileText];
  return ['其他', d.isHtml ? FileCode2 : FileText];
}

// Only inspect visible assistant replies, never process blocks, tool output or user uploads.
export function collectResults(groups, known, uid, topic) {
  const results = [];
  const seen = new Set();
  for (const group of groups.slice().reverse()) {
    if (group.type !== 'text' || !(group.assistantAuthored || group.sender?.isBot)) continue;
    for (const msg of [...(group.sourceMessages || [group.message])].reverse()) {
      const id = Number(msg.seq_id || msg.id);
      if (msg._streaming || msg._pending || String(msg.from_uid) === String(uid) ||
          (msg.topic_id && msg.topic_id !== topic) || !Number.isSafeInteger(id) || id < 1) continue;
      const blocks = Array.isArray(msg.content_blocks) ? msg.content_blocks : [];
      let items = blocks;
      if (!blocks.length) {
        let value = msg.content;
        if (typeof value === 'string' && value.trimStart().startsWith('{')) {
          try { value = JSON.parse(value); } catch { /* Plain text */ }
        }
        items = typeof value === 'object' ? [value] : [{type:'text', text:value}];
      }
      const add = (file, type, artifact) => {
        if (!file || typeof file.url !== 'string' || !file.url.trim()) return;
        const d = previewFileDescriptor(file);
        const key = type + ':' + d.key;
        if (seen.has(key)) return;
        seen.add(key);
        const [category, Icon] = classify(d, type);
        const name = String(file.name || file.file_name || file.title || category);
        results.push({ key, category, Icon, name, id, file, artifact, d });
      };
      for (const block of items) {
        if (block?.type === 'text' && typeof block.text === 'string') {
          for (const artifact of findKnownArtifactsInText(block.text, known)) {
            add(createCloudArtifactPreviewFile(artifact), 'artifact', artifact);
          }
        } else if (['file','image','video','audio'].includes(block?.type)) {
          const payload = block.payload || block;
          if (payload && typeof payload === 'object') add(messagePreviewPayload(msg, payload, topic, block.type), block.type);
        }
      }
    }
  }
  return results;
}

function Results({ groups, known, uid, topic, onPreview, onLocate, onApp, close }) {
  const ref = useRef(null);
  const [filter, setFilter] = useState('全部');
  const [query, setQuery] = useState('');
  const results = useMemo(() => collectResults(groups, known, uid, topic), [groups, known, uid, topic]);
  const available = categories.filter(c => c === '全部' || results.some(r => r.category === c));
  const selected = available.includes(filter) ? filter : '全部';
  const shown = results.filter(r => (selected === '全部' || selected === r.category) &&
    r.name.toLowerCase().includes(query.trim().toLowerCase()));
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const dismiss = () => dismissTideDialog(ref.current, close);
  return createPortal(<dialog ref={ref} className="qw-drawer" aria-label="本次成果"
    onCancel={e => { e.preventDefault(); dismiss(); }} onClick={e => { if (e.target === ref.current) dismiss(); }}>
    <section>
      <header><h2>本次成果</h2><span>{results.length}</span>
        <button type="button" aria-label="关闭成果" onClick={dismiss}><X size={17}/></button>
      </header>
      <p>当前已加载对话中，智能体交付的文件和造物</p>
      {results.length > 0 && <>
        <label><Search size={15}/><input type="search" data-cc-input-feedback="off" aria-label="搜索成果" placeholder="搜索成果名称"
          value={query} onChange={e => setQuery(e.target.value)}/></label>
        <nav aria-label="成果分类">{available.map(c => <button key={c} type="button" aria-pressed={selected === c}
          onClick={() => setFilter(c)}>{c}</button>)}</nav>
      </>}
      <div className="qw-list" key={selected}>
        {!shown.length && <div className="qw-empty"><FolderOpen size={32} strokeWidth={1.25}/>
          {results.length ? '没有匹配的成果' : '还没有交付的文件或造物'}</div>}
        {shown.map(({ key, name, category, Icon, file, id, artifact, d }) => {
          const app = artifact?.kind === 'mini_app' && Number(artifact.agent_uid || artifact.agentUid) > 0 && onApp;
          const locate = () => { close(); onLocate(id); };
          return <article key={key}>
            <button type="button" onClick={() => {
              if (app) { close(); onApp(artifact); }
              else if (d.canPreview) { close(); onPreview(file); }
              else locate();
            }}>
              <i data-kind={category}><Icon size={20} strokeWidth={1.6}/></i>
              <span><b>{name}</b><small>{[artifact ? category : d.ext?.toUpperCase() || category, d.sizeStr,
                app ? '打开应用' : d.canPreview ? '预览' : '查看原消息'].filter(Boolean).join(' · ')}</small></span>
            </button>
            {!artifact && d.downloadURL && <PwaDownloadLink href={d.downloadURL} download={name}
              target="_blank" rel="noopener noreferrer" title={'下载 ' + name} aria-label={'下载 ' + name}>
              <Download size={16}/>
            </PwaDownloadLink>}
            {(app || d.canPreview) && <button type="button" title="定位到原消息" aria-label={'定位原消息 ' + name}
              onClick={locate}><CornerUpLeft size={16}/></button>}
          </article>;
        })}
      </div>
    </section>
  </dialog>, document.body);
}

export default function TideResults(props) {
  const [open, setOpen] = useState(false);
  return <>
    <button className="qw-open" type="button" aria-label="本次成果" aria-haspopup="dialog" aria-expanded={open}
      title="本次成果" onClick={() => setOpen(true)}><FolderOpen size={16}/><span>成果</span></button>
    {open && <Results {...props} close={() => setOpen(false)}/>}
  </>;
}
