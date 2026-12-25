import React, { useEffect, useRef, useState } from 'react';
import { ImagePlus } from 'lucide-react';
import { reviewRequest } from '../utils/creation-review';

export async function normalizeCover(file) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024) {
    throw Error('请选择 10 MB 以内的 JPG、PNG 或 WebP 图片。');
  }
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw Error('无法读取这张图片，请换一张。');
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 960;
    canvas.height = 540;
    const context = canvas.getContext('2d');
    context.fillStyle = '#fffaf0';
    context.fillRect(0, 0, 960, 540);
    const scale = Math.max(960 / bitmap.width, 540 / bitmap.height);
    const w = bitmap.width * scale, h = bitmap.height * scale;
    context.drawImage(bitmap, (960-w)/2, (540-h)/2, w, h);
    for (const quality of [0.88, 0.76, 0.6, 0.45]) {
      const cover = canvas.toDataURL('image/jpeg', quality);
      if (cover.startsWith('data:image/jpeg;base64,') && cover.split(',')[1].length <= 256 * 1024) return cover;
    }
    throw Error('压缩后图片仍然太大，请换一张。');
  } finally {
    bitmap.close();
  }
}

export function CoverInput({ title, value, update }) {
  const picker = useRef(null);
  const [error, setError] = useState('');
  const processing = value === null;
  async function change(event) {
    const file = event.target.files[0];
    if (!file) return;
    event.target.value = '';
    setError('');
    update('cover', null);
    try {
      update('cover', await normalizeCover(file));
    } catch (e) {
      update('cover', value);
      setError(e.message || '请重新选择图片。');
    }
  }
  return <div className="qp-cover">
    {value ? <img src={value} alt={title + ' 封面预览'}/> : <span><ImagePlus size={24}/></span>}
    <div>
      <input hidden type="file" ref={picker} accept="image/jpeg,image/png,image/webp" onChange={change}
        aria-label={title + ' 封面'} disabled={processing}/>
      <button type="button" disabled={processing} onClick={() => picker.current.click()}>
        {processing ? '正在处理…' : value ? '更换封面' : '添加封面'}
      </button>
      {value && <button type="button" onClick={() => { setError(''); update('cover', undefined); }}>移除</button>}
      <small>选填 · 居中裁成 16∶9，支持 JPG、PNG、WebP，最大 10 MB。</small>
      {error && <p role="alert">{error}</p>}
    </div>
  </div>;
}

export function WorkCover({ item, fallback, className }) {
  const [full, setFull] = useState(null);
  useEffect(() => {
    if (!item.cover) return;
    let active = true;
    reviewRequest('cover', { seq: item.seq }).then(({cover}) => {
      if (active) setFull({ seq: item.seq, cover });
    }).catch(() => {}); // Keep the thumbnail when offline.
    return () => { active = false; };
  }, [item.seq, item.cover]);
  const src = (full?.seq === item.seq && full?.cover) || item.cover || fallback;
  return src ? <img className={className} src={src} alt={item.title + ' 封面'}/> : null;
}
