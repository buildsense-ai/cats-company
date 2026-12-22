import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AppWindow, X } from 'lucide-react';
import { api } from '../api';
import { useFeedback } from '../components/feedback-system';
import useDialogBehavior from '../utils/use-dialog-behavior';
import { IMAGE_UPLOAD_ACCEPT, validateImageUpload } from '../utils/upload-rules';

export default function AppMetadataEditor({ app, onClose, onSaved }) {
  const [title, setTitle] = useState(app.title || app.name || app.id);
  const [description, setDescription] = useState(app.description || '');
  const [iconURL, setIconURL] = useState(app.icon_url || '');
  // An application written before visibility existed is public: that is how the
  // gateway serves an entry with no owner or no visibility field.
  const [visibility, setVisibility] = useState(app.visibility === 'private' ? 'private' : 'public');
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const dialogRef = useRef(null);
  const titleRef = useRef(null);
  const fileRef = useRef(null);
  const busyRef = useRef(false);
  const confirming = useRef(false);
  const feedback = useFeedback();
  const activeRef = useRef(true);
  useEffect(() => {
    activeRef.current = true;
    return () => { activeRef.current = false; };
  }, []);
  const busy = saving || uploading;
  const dirty = title !== (app.title || app.name || app.id)
    || description !== (app.description || '')
    || iconURL !== (app.icon_url || '')
    || visibility !== (app.visibility === 'private' ? 'private' : 'public');
  const close = async () => {
    if (busyRef.current || confirming.current) return;
    if (!dirty) return onClose();
    confirming.current = true;
    try {
      const discard = await feedback.confirm({
        title: '放弃未保存的修改？',
        message: '关闭后，刚才编辑的应用信息将丢失。',
        confirmLabel: '放弃修改',
        cancelLabel: '继续编辑',
      });
      if (discard && activeRef.current && !busyRef.current) onClose();
    } finally {
      confirming.current = false;
    }
  };
  useDialogBehavior(dialogRef, { onClose: close, initialFocusRef: titleRef });

  const upload = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || busyRef.current) return;
    const validation = validateImageUpload(file);
    if (validation) { setError(validation); return; }
    busyRef.current = true;
    setUploading(true);
    setError('');
    try {
      const result = await api.uploadFile(file, 'image');
      if (!result.url) throw new Error('empty upload');
      setIconURL(result.url);
    } catch {
      setError('头像上传失败，请重试。');
    } finally {
      busyRef.current = false;
      setUploading(false);
    }
  };

  const save = async (event) => {
    event.preventDefault();
    if (busyRef.current || !title.trim()) return;
    busyRef.current = true;
    setSaving(true);
    setError('');
    try {
      const updated = await api.updateArtifactApp(app.id, {
        title: title.trim(), description: description.trim(), icon_url: iconURL, visibility,
      });
      if (activeRef.current) onSaved(updated);
    } catch (failure) {
      const refusedSwitch = failure.data?.error === 'artifact_visibility_not_applied';
      if (refusedSwitch) {
        // The switch is refused before anything is saved, so the record keeps the
        // audience it had. Showing the new one would leave the dialog claiming a
        // privacy the application does not have.
        setVisibility(app.visibility === 'private' ? 'private' : 'public');
      }
      setError(failure.status === 403
        ? '你已没有编辑权限，请关闭后刷新应用列表。'
        : refusedSwitch
          // The gateway did not confirm the switch, so the page is still open.
          // The server changes visibility before it saves the presentation, so
          // nothing was written.
          ? '「只有我自己」没有生效，应用仍是公开的，拿到链接的人仍然可以打开。这次修改没有保存，请稍后重试。'
          : '保存失败，修改内容已保留，请重试。');
    } finally {
      busyRef.current = false;
      setSaving(false);
    }
  };

  return createPortal(
    <div className="cc-app-editor-backdrop" onClick={(event) => {
      if (!dirty && event.target === event.currentTarget) close();
    }}>
      <section className="cc-app-editor" ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="cc-app-editor-title" tabIndex={-1}>
        <header>
          <h2 id="cc-app-editor-title">编辑应用信息</h2>
          <button type="button" className="cc-app-editor-close" aria-label="关闭编辑" onClick={close} disabled={busy}><X size={18} /></button>
        </header>
        <p className="cc-app-editor-hint">保存后，应用信息会立即更新。</p>
        <form onSubmit={save}>
          <div className="cc-app-editor-avatar-row">
            <span className="cc-app-card-avatar" aria-hidden="true">{iconURL ? <img src={iconURL} alt="" /> : <AppWindow size={22} />}</span>
            <button type="button" onClick={() => fileRef.current?.click()} disabled={busy}>{uploading ? '正在上传…' : '更换头像'}</button>
            {iconURL && <button type="button" onClick={() => setIconURL('')} disabled={busy}>移除头像</button>}
            <input ref={fileRef} type="file" accept={IMAGE_UPLOAD_ACCEPT} onChange={upload} aria-label="上传应用头像" hidden />
          </div>
          <label>名称<input ref={titleRef} value={title} onChange={(event) => setTitle(event.target.value)} maxLength={128} required disabled={busy} /></label>
          <label>介绍<textarea value={description} onChange={(event) => setDescription(event.target.value)} maxLength={1000} rows={4} placeholder="这个应用可以帮助大家做什么？" disabled={busy} /></label>
          <label>谁能打开
            <select value={visibility} onChange={(event) => setVisibility(event.target.value)} disabled={busy}>
              <option value="public">拿到链接的人都能打开</option>
              <option value="private">只有我自己</option>
            </select>
          </label>
          <p className="cc-app-editor-hint is-inline">
            {visibility === 'private'
              ? '保存后只有你的账号能打开它，分享出去的链接对别人无效。'
              : '应用地址公开可访问，分享链接对拿到的人有效。'}
          </p>
          {error && <p className="cc-app-editor-error" role="alert">{error}</p>}
          <footer>
            <button type="button" onClick={close} disabled={busy}>取消</button>
            <button type="submit" disabled={busy || !title.trim()}>{saving ? '正在保存…' : '保存'}</button>
          </footer>
        </form>
      </section>
    </div>, document.body,
  );
}
